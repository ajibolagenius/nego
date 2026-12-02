-- Fix manual deposit approval RPC & enable realtime for deposit_requests
-- 1. Replace non-existent `currency` column on public.transactions with `metadata`
-- 2. Add public.deposit_requests to supabase_realtime publication

CREATE OR REPLACE FUNCTION public.approve_deposit_request(
    p_request_id UUID,
    p_admin_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_req public.deposit_requests%ROWTYPE;
    v_coins_to_add INTEGER;
    v_current_balance INTEGER;
    v_new_balance INTEGER;
BEGIN
    SELECT * INTO v_req
    FROM public.deposit_requests
    WHERE id = p_request_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'status', 404, 'error', 'Deposit request not found');
    END IF;

    IF v_req.status <> 'pending' THEN
        RETURN jsonb_build_object('success', false, 'status', 409, 'error', 'Request is not pending');
    END IF;

    IF v_req.amount IS NULL OR v_req.amount <= 0 THEN
        RETURN jsonb_build_object('success', false, 'status', 400, 'error', 'Invalid deposit amount');
    END IF;

    v_coins_to_add := FLOOR(v_req.amount / 10)::INTEGER;
    IF v_coins_to_add <= 0 THEN
        RETURN jsonb_build_object('success', false, 'status', 400, 'error', 'Deposit amount too small to convert to coins');
    END IF;

    UPDATE public.deposit_requests
    SET status = 'approved',
        admin_notes = 'Approved by admin',
        updated_at = NOW()
    WHERE id = p_request_id;

    SELECT COALESCE(balance, 0) INTO v_current_balance
    FROM public.wallets
    WHERE user_id = v_req.user_id
    FOR UPDATE;

    IF NOT FOUND THEN
        v_new_balance := v_coins_to_add;
        INSERT INTO public.wallets (user_id, balance, escrow_balance)
        VALUES (v_req.user_id, v_new_balance, 0);
    ELSE
        v_new_balance := v_current_balance + v_coins_to_add;
        UPDATE public.wallets
        SET balance = v_new_balance,
            updated_at = NOW()
        WHERE user_id = v_req.user_id;
    END IF;

    INSERT INTO public.transactions (
        user_id,
        amount,
        coins,
        type,
        reference_id,
        description,
        status,
        metadata
    ) VALUES (
        v_req.user_id,
        v_coins_to_add,
        v_coins_to_add,
        'purchase',
        p_request_id,
        'Manual Deposit: ' || COALESCE(v_req.reference, 'Bank Transfer'),
        'completed',
        jsonb_build_object(
            'currency', 'NGN',
            'source', 'manual_deposit',
            'deposit_amount_ngn', v_req.amount,
            'approved_by', p_admin_id
        )
    );

    RETURN jsonb_build_object(
        'success', true,
        'user_id', v_req.user_id,
        'amount', v_req.amount,
        'coins_added', v_coins_to_add,
        'new_balance', v_new_balance,
        'reference', v_req.reference
    );
EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'status', 500, 'error', 'Failed to approve deposit: ' || SQLERRM);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.approve_deposit_request(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_deposit_request(UUID, UUID) TO service_role;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = 'deposit_requests'
    ) THEN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.deposit_requests;
    END IF;
END $$;
