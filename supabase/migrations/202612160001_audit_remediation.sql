-- Audit Remediation Migration
-- 1. Idempotent backfill of missing 'purchase' transaction rows for approved manual deposits
-- 2. Create public.audit_logs table (used by src/lib/admin/audit-log.ts)
-- 3. Harden public.unlock_media(UUID, UUID) with deterministic FOR UPDATE wallet row locks

-- ============================================================================
-- 1. Backfill missing purchase transactions for approved deposit_requests
-- ============================================================================
INSERT INTO public.transactions (
    user_id,
    amount,
    coins,
    type,
    reference_id,
    description,
    status,
    metadata,
    created_at
)
SELECT
    dr.user_id,
    FLOOR(dr.amount / 10)::INTEGER,
    FLOOR(dr.amount / 10)::INTEGER,
    'purchase',
    dr.id,
    'Manual Deposit: ' || COALESCE(dr.reference, 'Bank Transfer'),
    'completed',
    jsonb_build_object(
        'currency', 'NGN',
        'source', 'manual_deposit',
        'deposit_amount_ngn', dr.amount,
        'backfilled', true
    ),
    COALESCE(dr.updated_at, dr.created_at)
FROM public.deposit_requests dr
WHERE dr.status = 'approved'
  AND dr.user_id IS NOT NULL
  AND FLOOR(dr.amount / 10)::INTEGER > 0
  AND NOT EXISTS (
      SELECT 1
      FROM public.transactions t
      WHERE t.reference_id = dr.id
        AND t.type = 'purchase'
  );

-- ============================================================================
-- 2. Create public.audit_logs table
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    admin_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    action TEXT NOT NULL,
    resource_type TEXT NOT NULL CHECK (
        resource_type IN ('verification', 'withdrawal', 'payout', 'user', 'booking', 'media', 'deposit')
    ),
    resource_id TEXT NOT NULL,
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    ip_address TEXT,
    user_agent TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_admin_created
    ON public.audit_logs (admin_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_resource
    ON public.audit_logs (resource_type, resource_id);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at
    ON public.audit_logs (created_at DESC);

ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins can view audit logs" ON public.audit_logs;
CREATE POLICY "Admins can view audit logs"
    ON public.audit_logs FOR SELECT
    USING (
        EXISTS (
            SELECT 1
            FROM public.profiles
            WHERE profiles.id = auth.uid()
              AND profiles.role = 'admin'
        )
    );

DROP POLICY IF EXISTS "Admins can insert own audit logs" ON public.audit_logs;
CREATE POLICY "Admins can insert own audit logs"
    ON public.audit_logs FOR INSERT
    WITH CHECK (
        admin_id = auth.uid()
        AND EXISTS (
            SELECT 1
            FROM public.profiles
            WHERE profiles.id = auth.uid()
              AND profiles.role = 'admin'
        )
    );

REVOKE ALL ON public.audit_logs FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.audit_logs TO authenticated;
GRANT ALL ON public.audit_logs TO service_role;

-- ============================================================================
-- 3. Harden unlock_media(UUID, UUID) with deterministic FOR UPDATE wallet locks
-- ============================================================================
CREATE OR REPLACE FUNCTION public.unlock_media(
    p_user_id UUID,
    p_media_id UUID
)
RETURNS JSON
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_talent_id UUID;
    v_unlock_price NUMERIC;
    v_is_premium BOOLEAN;
    v_user_balance NUMERIC;
    v_talent_balance NUMERIC;
    v_already_unlocked BOOLEAN;
    v_new_user_balance NUMERIC;
    v_first_lock UUID;
    v_second_lock UUID;
    v_unlock_inserted INTEGER;
BEGIN
    IF auth.uid() IS NULL OR auth.uid() <> p_user_id THEN
        RETURN json_build_object('success', false, 'error', 'Forbidden');
    END IF;

    SELECT talent_id, unlock_price, is_premium
    INTO v_talent_id, v_unlock_price, v_is_premium
    FROM public.media
    WHERE id = p_media_id;

    IF v_talent_id IS NULL THEN
        RETURN json_build_object('success', false, 'error', 'Content not found');
    END IF;

    IF NOT v_is_premium OR v_unlock_price IS NULL OR v_unlock_price <= 0 THEN
        RETURN json_build_object('success', false, 'error', 'This content is not available for unlock');
    END IF;

    IF v_talent_id = p_user_id THEN
        RETURN json_build_object('success', false, 'error', 'You cannot unlock your own content');
    END IF;

    -- Lock both wallets in deterministic UUID order before checking unlock/balances
    IF p_user_id::TEXT < v_talent_id::TEXT THEN
        v_first_lock := p_user_id;
        v_second_lock := v_talent_id;
    ELSE
        v_first_lock := v_talent_id;
        v_second_lock := p_user_id;
    END IF;

    PERFORM 1 FROM public.wallets WHERE user_id = v_first_lock FOR UPDATE;
    IF v_second_lock IS DISTINCT FROM v_first_lock THEN
        PERFORM 1 FROM public.wallets WHERE user_id = v_second_lock FOR UPDATE;
    END IF;

    SELECT EXISTS (
        SELECT 1
        FROM public.user_unlocks
        WHERE user_id = p_user_id AND media_id = p_media_id
    ) INTO v_already_unlocked;

    IF v_already_unlocked THEN
        RETURN json_build_object('success', false, 'error', 'This content is already unlocked');
    END IF;

    SELECT balance INTO v_user_balance
    FROM public.wallets
    WHERE user_id = p_user_id;

    IF v_user_balance IS NULL THEN
        RETURN json_build_object('success', false, 'error', 'User wallet not found');
    END IF;

    IF v_user_balance < v_unlock_price THEN
        RETURN json_build_object(
            'success', false,
            'error', format('Insufficient balance. You need %s coins but only have %s coins.', v_unlock_price, v_user_balance)
        );
    END IF;

    SELECT balance INTO v_talent_balance
    FROM public.wallets
    WHERE user_id = v_talent_id;

    IF v_talent_balance IS NULL THEN
        RETURN json_build_object('success', false, 'error', 'Talent wallet not found');
    END IF;

    INSERT INTO public.user_unlocks (user_id, media_id)
    VALUES (p_user_id, p_media_id)
    ON CONFLICT (user_id, media_id) DO NOTHING;

    GET DIAGNOSTICS v_unlock_inserted = ROW_COUNT;
    IF v_unlock_inserted = 0 THEN
        RETURN json_build_object('success', false, 'error', 'This content is already unlocked');
    END IF;

    v_new_user_balance := v_user_balance - v_unlock_price;

    UPDATE public.wallets
    SET balance = v_new_user_balance,
        updated_at = NOW()
    WHERE user_id = p_user_id;

    UPDATE public.wallets
    SET balance = v_talent_balance + v_unlock_price,
        updated_at = NOW()
    WHERE user_id = v_talent_id;

    INSERT INTO public.transactions (user_id, amount, coins, type, status, reference_id, description)
    VALUES
        (p_user_id, -v_unlock_price, -v_unlock_price, 'premium_unlock', 'completed', p_media_id, 'Unlocked premium content'),
        (v_talent_id, v_unlock_price, v_unlock_price, 'premium_unlock', 'completed', p_media_id, 'Content unlock payment');

    RETURN json_build_object(
        'success', true,
        'message', 'Content unlocked successfully',
        'new_balance', v_new_user_balance
    );
EXCEPTION WHEN OTHERS THEN
    RETURN json_build_object('success', false, 'error', 'Failed to process unlock. Please try again.');
END;
$$;

GRANT EXECUTE ON FUNCTION public.unlock_media(UUID, UUID) TO authenticated;

COMMENT ON FUNCTION public.unlock_media(UUID, UUID) IS 'Unlocks premium media for the calling user with deterministic FOR UPDATE wallet locks; price and payee are read from the media row; caller must equal p_user_id.';
