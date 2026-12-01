-- Security Hardening Migration
-- Addresses critical/high findings:
--   1. Revoke direct client updates to public.wallets (prevent arbitrary coin minting)
--   2. Guard privileged columns on public.profiles (prevent privilege escalation to admin)
--   3. Harden handle_gift() with caller verification & revoke direct client execution
--   4. Revoke direct client inserts/updates/deletes on public.transactions
--   5. Revoke direct client inserts on public.bookings
--   6. Guard public.verifications against client-side status/review tampering
--   7. Add atomic SECURITY DEFINER RPCs for booking creation, completion/escrow release,
--      deposit approval, and withdrawal approval (all restricted to service_role)

-- ============================================================================
-- 1. Lock down public.wallets mutations from client/authenticated sessions
-- ============================================================================
DROP POLICY IF EXISTS update_own_wallet ON public.wallets;
REVOKE INSERT, UPDATE, DELETE ON public.wallets FROM anon, authenticated;

-- ============================================================================
-- 2. Guard privileged columns on public.profiles
-- ============================================================================
CREATE OR REPLACE FUNCTION public.guard_profile_privileged_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF COALESCE(auth.role(), '') <> 'service_role'
       AND current_user NOT IN ('postgres', 'supabase_admin') THEN
        IF NEW.role IS DISTINCT FROM OLD.role
           OR NEW.is_verified IS DISTINCT FROM OLD.is_verified
           OR NEW.is_suspended IS DISTINCT FROM OLD.is_suspended
           OR NEW.suspension_reason IS DISTINCT FROM OLD.suspension_reason
           OR NEW.suspended_at IS DISTINCT FROM OLD.suspended_at
           OR NEW.suspended_by IS DISTINCT FROM OLD.suspended_by
           OR NEW.admin_notes IS DISTINCT FROM OLD.admin_notes
           OR NEW.zora_credits IS DISTINCT FROM OLD.zora_credits
           OR NEW.loyalty_points IS DISTINCT FROM OLD.loyalty_points
           OR NEW.membership_tier IS DISTINCT FROM OLD.membership_tier THEN
            RAISE EXCEPTION 'Forbidden: cannot modify privileged profile fields';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_profile_privileged_columns ON public.profiles;
CREATE TRIGGER trg_guard_profile_privileged_columns
    BEFORE UPDATE ON public.profiles
    FOR EACH ROW
    EXECUTE FUNCTION public.guard_profile_privileged_columns();

-- ============================================================================
-- 3. Harden handle_gift() and restrict execution to service_role
-- ============================================================================
CREATE OR REPLACE FUNCTION public.handle_gift(
    p_sender_id UUID,
    p_recipient_id UUID,
    p_amount INTEGER,
    p_message TEXT DEFAULT NULL
)
RETURNS JSON
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_sender_balance INTEGER;
    v_recipient_balance INTEGER;
    v_gift_id UUID;
    v_sender_name TEXT;
    v_recipient_name TEXT;
BEGIN
    IF COALESCE(auth.role(), '') <> 'service_role'
       AND (auth.uid() IS NULL OR auth.uid() <> p_sender_id) THEN
        RETURN json_build_object('success', false, 'error', 'Forbidden');
    END IF;

    IF p_sender_id IS NULL THEN
        RETURN json_build_object('success', false, 'error', 'Sender ID is required');
    END IF;

    IF p_recipient_id IS NULL THEN
        RETURN json_build_object('success', false, 'error', 'Recipient ID is required');
    END IF;

    IF p_amount IS NULL OR p_amount < 100 THEN
        RETURN json_build_object('success', false, 'error', 'Minimum gift amount is 100 coins');
    END IF;

    IF p_amount > 1000000 THEN
        RETURN json_build_object('success', false, 'error', 'Maximum gift amount is 1,000,000 coins');
    END IF;

    IF p_sender_id = p_recipient_id THEN
        RETURN json_build_object('success', false, 'error', 'You cannot send a gift to yourself');
    END IF;

    SELECT COALESCE(display_name, 'Someone') INTO v_sender_name
    FROM public.profiles
    WHERE id = p_sender_id;

    SELECT COALESCE(display_name, 'Talent') INTO v_recipient_name
    FROM public.profiles
    WHERE id = p_recipient_id;

    SELECT balance INTO v_sender_balance
    FROM public.wallets
    WHERE user_id = p_sender_id
    FOR UPDATE;

    IF v_sender_balance IS NULL THEN
        RETURN json_build_object('success', false, 'error', 'Your wallet was not found');
    END IF;

    IF v_sender_balance < p_amount THEN
        RETURN json_build_object(
            'success', false,
            'error', format('Insufficient balance. You have %s coins.', v_sender_balance)
        );
    END IF;

    SELECT balance INTO v_recipient_balance
    FROM public.wallets
    WHERE user_id = p_recipient_id
    FOR UPDATE;

    IF v_recipient_balance IS NULL THEN
        INSERT INTO public.wallets (user_id, balance, escrow_balance)
        VALUES (p_recipient_id, 0, 0)
        ON CONFLICT (user_id) DO NOTHING;
    END IF;

    UPDATE public.wallets
    SET balance = balance - p_amount,
        updated_at = NOW()
    WHERE user_id = p_sender_id;

    UPDATE public.wallets
    SET balance = balance + p_amount,
        updated_at = NOW()
    WHERE user_id = p_recipient_id;

    INSERT INTO public.gifts (sender_id, recipient_id, amount, message)
    VALUES (p_sender_id, p_recipient_id, p_amount, p_message)
    RETURNING id INTO v_gift_id;

    INSERT INTO public.transactions (user_id, amount, coins, type, status, description, reference_id)
    VALUES
        (p_sender_id, -p_amount, -p_amount, 'gift', 'completed', 'Gift to ' || v_recipient_name, v_gift_id),
        (p_recipient_id, p_amount, p_amount, 'gift', 'completed', 'Gift from ' || v_sender_name, v_gift_id);

    INSERT INTO public.notifications (user_id, type, title, message, data)
    VALUES (
        p_recipient_id,
        'general',
        'You received a gift! 🎁',
        CASE
            WHEN p_message IS NOT NULL AND p_message != ''
            THEN v_sender_name || ' sent you ' || p_amount || ' coins: "' || LEFT(p_message, 100) || CASE WHEN LENGTH(p_message) > 100 THEN '...' ELSE '' END || '"'
            ELSE v_sender_name || ' sent you ' || p_amount || ' coins'
        END,
        jsonb_build_object(
            'gift_id', v_gift_id,
            'gift_amount', p_amount,
            'sender_id', p_sender_id,
            'sender_name', v_sender_name
        )
    );

    RETURN json_build_object(
        'success', true,
        'message', 'Gift sent successfully',
        'new_balance', v_sender_balance - p_amount,
        'gift_id', v_gift_id
    );
EXCEPTION WHEN OTHERS THEN
    RETURN json_build_object(
        'success', false,
        'error', 'Transaction failed: ' || SQLERRM
    );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.handle_gift(UUID, UUID, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.handle_gift(UUID, UUID, INTEGER, TEXT) TO service_role;

-- ============================================================================
-- 4. Lock down public.transactions and public.bookings direct client inserts
-- ============================================================================
DROP POLICY IF EXISTS insert_own_transactions ON public.transactions;
REVOKE INSERT, UPDATE, DELETE ON public.transactions FROM anon, authenticated;

DROP POLICY IF EXISTS "Clients can create bookings" ON public.bookings;
REVOKE INSERT ON public.bookings FROM anon, authenticated;

-- Restrict process_successful_transaction to service_role if present
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = 'process_successful_transaction'
    ) THEN
        REVOKE EXECUTE ON FUNCTION public.process_successful_transaction(TEXT, NUMERIC, TEXT) FROM PUBLIC, anon, authenticated;
        GRANT EXECUTE ON FUNCTION public.process_successful_transaction(TEXT, NUMERIC, TEXT) TO service_role;
    END IF;
END $$;

-- ============================================================================
-- 5. Guard public.verifications against client-side status/review tampering
-- ============================================================================
CREATE OR REPLACE FUNCTION public.guard_verification_client_writes()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF COALESCE(auth.role(), '') <> 'service_role'
       AND current_user NOT IN ('postgres', 'supabase_admin') THEN
        IF NEW.status IS DISTINCT FROM 'pending'
           OR NEW.admin_notes IS NOT NULL
           OR NEW.reviewed_by IS NOT NULL
           OR NEW.reviewed_at IS NOT NULL THEN
            RAISE EXCEPTION 'Forbidden: verification review fields are server-controlled';
        END IF;

        IF TG_OP = 'UPDATE' AND OLD.status IS DISTINCT FROM 'pending' THEN
            RAISE EXCEPTION 'Forbidden: cannot modify a reviewed verification';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_verification_client_writes ON public.verifications;
CREATE TRIGGER trg_guard_verification_client_writes
    BEFORE INSERT OR UPDATE ON public.verifications
    FOR EACH ROW
    EXECUTE FUNCTION public.guard_verification_client_writes();

-- ============================================================================
-- 6. Atomic SECURITY DEFINER RPCs (service_role only)
-- ============================================================================

-- 6a. Create booking with server-computed pricing and atomic wallet escrow hold
CREATE OR REPLACE FUNCTION public.create_booking_with_escrow(
    p_client_id UUID,
    p_talent_id UUID,
    p_service_ids UUID[],
    p_scheduled_at TIMESTAMPTZ,
    p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_talent_role user_role;
    v_talent_name TEXT;
    v_total_price INTEGER;
    v_matched_count INTEGER;
    v_services_snapshot JSONB;
    v_client_balance INTEGER;
    v_client_escrow INTEGER;
    v_booking_id UUID;
    v_unique_service_ids UUID[];
BEGIN
    IF p_client_id IS NULL OR p_talent_id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'status', 400, 'error', 'Client and talent IDs are required');
    END IF;

    IF p_client_id = p_talent_id THEN
        RETURN jsonb_build_object('success', false, 'status', 400, 'error', 'You cannot book yourself');
    END IF;

    SELECT ARRAY(SELECT DISTINCT unnest(p_service_ids)) INTO v_unique_service_ids;
    IF v_unique_service_ids IS NULL OR array_length(v_unique_service_ids, 1) IS NULL THEN
        RETURN jsonb_build_object('success', false, 'status', 400, 'error', 'At least one service must be selected');
    END IF;

    SELECT role, COALESCE(display_name, 'Talent')
    INTO v_talent_role, v_talent_name
    FROM public.profiles
    WHERE id = p_talent_id;

    IF v_talent_role IS NULL OR v_talent_role <> 'talent' THEN
        RETURN jsonb_build_object('success', false, 'status', 404, 'error', 'Talent not found');
    END IF;

    SELECT
        COUNT(*)::INTEGER,
        COALESCE(SUM(tm.price), 0)::INTEGER,
        COALESCE(
            jsonb_agg(
                jsonb_build_object(
                    'service_id', tm.id,
                    'service_name', st.name,
                    'price', tm.price
                )
            ),
            '[]'::jsonb
        )
    INTO v_matched_count, v_total_price, v_services_snapshot
    FROM public.talent_menus tm
    LEFT JOIN public.service_types st ON st.id = tm.service_type_id
    WHERE tm.talent_id = p_talent_id
      AND tm.is_active = TRUE
      AND tm.id = ANY(v_unique_service_ids);

    IF v_matched_count <> array_length(v_unique_service_ids, 1) OR v_total_price <= 0 THEN
        RETURN jsonb_build_object('success', false, 'status', 400, 'error', 'One or more selected services are invalid or inactive');
    END IF;

    SELECT COALESCE(balance, 0), COALESCE(escrow_balance, 0)
    INTO v_client_balance, v_client_escrow
    FROM public.wallets
    WHERE user_id = p_client_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'status', 404, 'error', 'Client wallet not found');
    END IF;

    IF v_client_balance < v_total_price THEN
        RETURN jsonb_build_object(
            'success', false,
            'status', 400,
            'error', format('Insufficient balance. You need %s coins but have %s coins.', v_total_price, v_client_balance)
        );
    END IF;

    UPDATE public.wallets
    SET balance = v_client_balance - v_total_price,
        escrow_balance = v_client_escrow + v_total_price,
        updated_at = NOW()
    WHERE user_id = p_client_id;

    INSERT INTO public.bookings (
        client_id,
        talent_id,
        total_price,
        services_snapshot,
        status,
        scheduled_at,
        notes
    ) VALUES (
        p_client_id,
        p_talent_id,
        v_total_price,
        v_services_snapshot,
        'verification_pending',
        p_scheduled_at,
        NULLIF(TRIM(COALESCE(p_notes, '')), '')
    )
    RETURNING id INTO v_booking_id;

    INSERT INTO public.transactions (
        user_id,
        amount,
        coins,
        type,
        status,
        reference_id,
        description
    ) VALUES (
        p_client_id,
        -v_total_price,
        -v_total_price,
        'booking',
        'completed',
        v_booking_id,
        'Booking with ' || v_talent_name
    );

    RETURN jsonb_build_object(
        'success', true,
        'booking_id', v_booking_id,
        'total_price', v_total_price,
        'new_balance', v_client_balance - v_total_price
    );
EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'status', 500, 'error', 'Failed to create booking: ' || SQLERRM);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.create_booking_with_escrow(UUID, UUID, UUID[], TIMESTAMPTZ, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_booking_with_escrow(UUID, UUID, UUID[], TIMESTAMPTZ, TEXT) TO service_role;

-- 6b. Complete booking and release escrow atomically (enforcing net_amount & idempotency)
CREATE OR REPLACE FUNCTION public.complete_booking_and_release_escrow(
    p_booking_id UUID,
    p_actor_id UUID,
    p_is_admin BOOLEAN DEFAULT FALSE,
    p_only_release_escrow BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_booking public.bookings%ROWTYPE;
    v_client_escrow INTEGER;
    v_talent_balance INTEGER;
    v_platform_fee INTEGER;
    v_net_amount INTEGER;
    v_already_released BOOLEAN;
    v_first_lock UUID;
    v_second_lock UUID;
BEGIN
    SELECT * INTO v_booking
    FROM public.bookings
    WHERE id = p_booking_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'status', 404, 'error', 'Booking not found');
    END IF;

    IF NOT p_is_admin AND v_booking.talent_id IS DISTINCT FROM p_actor_id THEN
        RETURN jsonb_build_object('success', false, 'status', 403, 'error', 'Forbidden');
    END IF;

    IF p_only_release_escrow THEN
        IF v_booking.status <> 'completed' THEN
            RETURN jsonb_build_object('success', false, 'status', 400, 'error', 'Booking is not completed. Current status: ' || v_booking.status::TEXT);
        END IF;
    ELSE
        IF v_booking.status <> 'confirmed' THEN
            RETURN jsonb_build_object('success', false, 'status', 400, 'error', 'Booking cannot be completed. Current status: ' || v_booking.status::TEXT);
        END IF;
    END IF;

    SELECT EXISTS (
        SELECT 1 FROM public.transactions
        WHERE reference_id = p_booking_id
          AND user_id = v_booking.talent_id
          AND type = 'booking'
    ) INTO v_already_released;

    IF v_already_released THEN
        IF NOT p_only_release_escrow AND v_booking.status = 'confirmed' THEN
            UPDATE public.bookings
            SET status = 'completed', updated_at = NOW()
            WHERE id = p_booking_id;
        END IF;

        RETURN jsonb_build_object(
            'success', true,
            'already_released', true,
            'released_amount', COALESCE(v_booking.net_amount, v_booking.total_price),
            'platform_fee', COALESCE(v_booking.platform_fee, 0)
        );
    END IF;

    -- Lock wallets in deterministic UUID order to prevent deadlocks
    IF v_booking.client_id::TEXT < v_booking.talent_id::TEXT THEN
        v_first_lock := v_booking.client_id;
        v_second_lock := v_booking.talent_id;
    ELSE
        v_first_lock := v_booking.talent_id;
        v_second_lock := v_booking.client_id;
    END IF;

    PERFORM 1 FROM public.wallets WHERE user_id = v_first_lock FOR UPDATE;
    IF v_second_lock IS DISTINCT FROM v_first_lock THEN
        PERFORM 1 FROM public.wallets WHERE user_id = v_second_lock FOR UPDATE;
    END IF;

    SELECT COALESCE(escrow_balance, 0) INTO v_client_escrow
    FROM public.wallets
    WHERE user_id = v_booking.client_id;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'status', 404, 'error', 'Client wallet not found');
    END IF;

    IF v_client_escrow < v_booking.total_price THEN
        RETURN jsonb_build_object(
            'success', false,
            'status', 400,
            'error', format('Insufficient escrow balance. Expected: %s, Available: %s', v_booking.total_price, v_client_escrow)
        );
    END IF;

    v_platform_fee := COALESCE(v_booking.platform_fee, ROUND(v_booking.total_price * 0.2)::INTEGER);
    v_net_amount := COALESCE(v_booking.net_amount, v_booking.total_price - v_platform_fee);

    UPDATE public.wallets
    SET escrow_balance = v_client_escrow - v_booking.total_price,
        updated_at = NOW()
    WHERE user_id = v_booking.client_id;

    SELECT COALESCE(balance, 0) INTO v_talent_balance
    FROM public.wallets
    WHERE user_id = v_booking.talent_id;

    IF NOT FOUND THEN
        INSERT INTO public.wallets (user_id, balance, escrow_balance)
        VALUES (v_booking.talent_id, v_net_amount, 0);
    ELSE
        UPDATE public.wallets
        SET balance = v_talent_balance + v_net_amount,
            updated_at = NOW()
        WHERE user_id = v_booking.talent_id;
    END IF;

    UPDATE public.bookings
    SET status = 'completed',
        platform_fee = COALESCE(platform_fee, v_platform_fee),
        net_amount = COALESCE(net_amount, v_net_amount),
        updated_at = NOW()
    WHERE id = p_booking_id;

    INSERT INTO public.transactions (
        user_id,
        amount,
        coins,
        type,
        status,
        description,
        reference_id
    ) VALUES (
        v_booking.talent_id,
        v_net_amount,
        v_net_amount,
        'booking',
        'completed',
        'Earnings from completed booking #' || LEFT(p_booking_id::TEXT, 8),
        p_booking_id
    );

    RETURN jsonb_build_object(
        'success', true,
        'already_released', false,
        'released_amount', v_net_amount,
        'platform_fee', v_platform_fee
    );
EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'status', 500, 'error', 'Failed to release escrow: ' || SQLERRM);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.complete_booking_and_release_escrow(UUID, UUID, BOOLEAN, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_booking_and_release_escrow(UUID, UUID, BOOLEAN, BOOLEAN) TO service_role;

-- 6c. Atomic admin deposit request approval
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
        currency
    ) VALUES (
        v_req.user_id,
        v_coins_to_add,
        v_coins_to_add,
        'purchase',
        p_request_id,
        'Manual Deposit: ' || COALESCE(v_req.reference, 'Bank Transfer'),
        'completed',
        'NGN'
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

-- 6d. Atomic admin withdrawal request approval
CREATE OR REPLACE FUNCTION public.approve_withdrawal_request(
    p_request_id UUID,
    p_admin_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_req RECORD;
    v_current_balance INTEGER;
    v_new_balance INTEGER;
BEGIN
    SELECT id, talent_id, amount, status
    INTO v_req
    FROM public.withdrawal_requests
    WHERE id = p_request_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'status', 404, 'error', 'Withdrawal request not found');
    END IF;

    IF v_req.status <> 'pending' THEN
        RETURN jsonb_build_object('success', false, 'status', 409, 'error', 'Withdrawal request is already ' || v_req.status::TEXT);
    END IF;

    IF v_req.amount IS NULL OR v_req.amount <= 0 THEN
        RETURN jsonb_build_object('success', false, 'status', 400, 'error', 'Invalid withdrawal amount');
    END IF;

    SELECT COALESCE(balance, 0) INTO v_current_balance
    FROM public.wallets
    WHERE user_id = v_req.talent_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'status', 404, 'error', 'Talent wallet not found');
    END IF;

    IF v_current_balance < v_req.amount THEN
        RETURN jsonb_build_object(
            'success', false,
            'status', 400,
            'error', format('Insufficient balance. Current: %s coins, Required: %s coins', v_current_balance, v_req.amount)
        );
    END IF;

    v_new_balance := v_current_balance - v_req.amount;

    UPDATE public.wallets
    SET balance = v_new_balance,
        updated_at = NOW()
    WHERE user_id = v_req.talent_id;

    UPDATE public.withdrawal_requests
    SET status = 'approved',
        processed_at = NOW()
    WHERE id = p_request_id;

    INSERT INTO public.transactions (
        user_id,
        amount,
        coins,
        type,
        status,
        description,
        reference_id
    ) VALUES (
        v_req.talent_id,
        0,
        -v_req.amount,
        'payout',
        'completed',
        'Withdrawal payout - ' || v_req.amount::TEXT || ' coins',
        p_request_id
    );

    RETURN jsonb_build_object(
        'success', true,
        'talent_id', v_req.talent_id,
        'amount', v_req.amount,
        'new_balance', v_new_balance
    );
EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'status', 500, 'error', 'Failed to approve withdrawal: ' || SQLERRM);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.approve_withdrawal_request(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_withdrawal_request(UUID, UUID) TO service_role;
