'use client'

import {
    Bank, CheckCircle, XCircle, Clock, MagnifyingGlass,
    ArrowUpRight, ArrowsClockwise, ImageSquare, CalendarBlank,
    Warning, ShieldCheck, Receipt, X
} from '@phosphor-icons/react'
import Image from 'next/image'
import { useState, useEffect } from 'react'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'

interface DepositRequest {
    id: string
    user_id: string
    amount: number
    proof_url: string
    status: 'pending' | 'approved' | 'rejected'
    reference: string | null
    admin_notes: string | null
    created_at: string
    profiles: {
        email: string | null
        full_name: string | null
        display_name: string | null
        username: string | null
        avatar_url: string | null
    } | null
}

const VERIFICATION_CHECKLIST_ITEMS = [
    {
        id: 'full_receipt',
        label: 'Full receipt uploaded (not a summary screen) showing recipient: Nego Entertainment — Moniepoint 8118745886',
    },
    {
        id: 'reference_visible',
        label: 'Session ID / Transaction Reference is clearly visible on the receipt',
    },
    {
        id: 'statement_matched',
        label: 'Matching Naira credit alert confirmed on Moniepoint bank statement',
    },
] as const

const QUICK_REJECT_REASONS = [
    'Incomplete proof: please upload full transaction receipt showing recipient account and Session ID (not a summary screen)',
    'Transfer not found on Moniepoint bank statement',
    'Declared amount does not match receipt',
] as const

function getUserIdentity(profiles: DepositRequest['profiles']) {
    const displayName = profiles?.display_name?.trim() || ''
    const fullName = profiles?.full_name?.trim() || ''
    const primaryName = displayName || fullName || 'Unknown'
    const secondaryFullName =
        displayName && fullName && displayName.toLowerCase() !== fullName.toLowerCase()
            ? fullName
            : null
    const avatarSource = displayName || fullName || profiles?.email || '?'
    return {
        primaryName,
        secondaryFullName,
        username: profiles?.username?.trim() || null,
        email: profiles?.email?.trim() || null,
        initial: avatarSource.charAt(0).toUpperCase(),
    }
}

export default function DepositsPage() {
    const supabase = createClient()
    const [deposits, setDeposits] = useState<DepositRequest[]>([])
    const [loading, setLoading] = useState(true)
    const [filter, setFilter] = useState<'all' | 'pending' | 'approved' | 'rejected'>('pending')
    const [searchQuery, setSearchQuery] = useState('')
    const [processingId, setProcessingId] = useState<string | null>(null)
    const [reviewModalOpen, setReviewModalOpen] = useState(false)
    const [selectedDeposit, setSelectedDeposit] = useState<DepositRequest | null>(null)
    const [rejectReason, setRejectReason] = useState('')
    const [lightboxImage, setLightboxImage] = useState<string | null>(null)
    const [checks, setChecks] = useState({
        full_receipt: false,
        reference_visible: false,
        statement_matched: false,
    })

    const allChecksConfirmed = checks.full_receipt && checks.reference_visible && checks.statement_matched

    const resetReviewChecks = () => {
        setChecks({
            full_receipt: false,
            reference_visible: false,
            statement_matched: false,
        })
    }

    const closeReviewModal = () => {
        setReviewModalOpen(false)
        setSelectedDeposit(null)
        setRejectReason('')
        resetReviewChecks()
    }

    useEffect(() => {
        fetchDeposits()

        // Real-time subscription
        const channel = supabase
            .channel('deposit_requests_changes')
            .on('postgres_changes', {
                event: '*',
                schema: 'public',
                table: 'deposit_requests'
            }, () => {
                fetchDeposits()
            })
            .subscribe()

        return () => {
            supabase.removeChannel(channel)
        }
    }, [])

    const fetchDeposits = async () => {
        try {
            const response = await fetch('/api/admin/deposits', { cache: 'no-store' })
            const data = await response.json()
            if (!response.ok) throw new Error(data.error || 'Failed to load deposits')
            setDeposits(data.deposits || [])
        } catch (error) {
            console.error('Error fetching deposits:', error)
            toast.error('Failed to load deposits')
        } finally {
            setLoading(false)
        }
    }

    const handleApprove = async (deposit: DepositRequest) => {
        if (!allChecksConfirmed) {
            toast.error('Please complete all verification checks before approving')
            return
        }
        if (!confirm(`Are you sure you want to approve this deposit of ₦${deposit.amount.toLocaleString()}?`)) return

        setProcessingId(deposit.id)
        try {
            const response = await fetch('/api/admin/deposits/approve', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ requestId: deposit.id }),
            })

            const data = await response.json()
            if (!response.ok) throw new Error(data.error || 'Failed to approve')

            toast.success('Deposit approved and wallet credited')
            closeReviewModal()
            await fetchDeposits()
        } catch (error) {
            console.error('Approval error:', error)
            toast.error(error instanceof Error ? error.message : 'An unknown error occurred')
        } finally {
            setProcessingId(null)
        }
    }

    const handleReject = async () => {
        if (!selectedDeposit || !rejectReason.trim()) {
            toast.error('Please provide a reason for rejection')
            return
        }

        setProcessingId(selectedDeposit.id)
        try {
            const response = await fetch('/api/admin/deposits/reject', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    requestId: selectedDeposit.id,
                    reason: rejectReason
                }),
            })

            const data = await response.json()
            if (!response.ok) throw new Error(data.error || 'Failed to reject')

            toast.success('Deposit rejected')
            closeReviewModal()
            await fetchDeposits()
        } catch (error) {
            console.error('Rejection error:', error)
            toast.error(error instanceof Error ? error.message : 'An unknown error occurred')
        } finally {
            setProcessingId(null)
        }
    }

    const openReview = (deposit: DepositRequest) => {
        setSelectedDeposit(deposit)
        setReviewModalOpen(true)
        setRejectReason('')
        resetReviewChecks()
    }

    const filteredDeposits = deposits.filter(d => {
        const matchesStatus = filter === 'all' ? true : d.status === filter
        if (!matchesStatus) return false

        const q = searchQuery.trim().toLowerCase()
        if (!q) return true

        const haystack = [
            d.profiles?.display_name,
            d.profiles?.full_name,
            d.profiles?.username,
            d.profiles?.email,
            d.reference,
            d.id,
            String(d.amount),
        ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase()

        return haystack.includes(q)
    })

    const formatNaira = (amount: number) => {
        return new Intl.NumberFormat('en-NG', {
            style: 'currency',
            currency: 'NGN',
            minimumFractionDigits: 0
        }).format(amount)
    }

    return (
        <div className="p-4 lg:p-8 space-y-6">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div>
                    <h1 className="text-2xl font-bold text-white flex items-center gap-2">
                        <Bank size={32} weight="duotone" className="text-[#df2531]" aria-hidden="true" />
                        Deposit Requests
                    </h1>
                    <p className="text-white/50 text-sm mt-1">
                        Manage manual bank transfer confirmations
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                    <div className="relative flex-1 min-w-[220px] sm:w-72">
                        <MagnifyingGlass size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-white/40" aria-hidden="true" />
                        <input
                            type="text"
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            placeholder="Search name, email, ref, amount..."
                            aria-label="Search deposit requests"
                            className="w-full bg-white/5 border border-white/10 rounded-xl pl-9 pr-8 py-2 text-sm text-white placeholder:text-white/40 focus:border-[#df2531] focus:outline-none"
                        />
                        {searchQuery && (
                            <button
                                type="button"
                                onClick={() => setSearchQuery('')}
                                aria-label="Clear search"
                                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-white/40 hover:text-white"
                            >
                                <X size={14} />
                            </button>
                        )}
                    </div>

                    <button
                        onClick={() => {
                            setLoading(true)
                            fetchDeposits()
                        }}
                        className="p-2 bg-white/5 hover:bg-white/10 text-white/60 hover:text-white rounded-xl transition-colors"
                        title="Refresh list"
                    >
                        <ArrowsClockwise size={20} className={loading ? 'animate-spin' : ''} />
                    </button>

                    <div className="flex bg-white/5 p-1 rounded-xl">
                        {(['pending', 'approved', 'rejected', 'all'] as const).map((f) => (
                            <button
                                key={f}
                                onClick={() => setFilter(f)}
                                className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${filter === f
                                    ? 'bg-[#df2531] text-white shadow-lg'
                                    : 'text-white/60 hover:text-white hover:bg-white/5'
                                    }`}
                            >
                                {f.charAt(0).toUpperCase() + f.slice(1)}
                            </button>
                        ))}
                    </div>
                </div>
            </div>

            {/* List */}
            <div className="bg-white/5 border border-white/10 rounded-2xl overflow-hidden">
                <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm text-white/70">
                        <thead className="bg-white/5 text-white font-medium uppercase text-xs">
                            <tr>
                                <th className="px-6 py-4">User</th>
                                <th className="px-6 py-4">Amount</th>
                                <th className="px-6 py-4">Proof</th>
                                <th className="px-6 py-4">Date</th>
                                <th className="px-6 py-4">Status</th>
                                <th className="px-6 py-4 text-right">Actions</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-white/5">
                            {loading ? (
                                Array.from({ length: 5 }).map((_, i) => (
                                    <tr key={i} className="animate-pulse">
                                        <td colSpan={6} className="px-6 py-4">
                                            <div className="h-4 bg-white/5 rounded w-full"></div>
                                        </td>
                                    </tr>
                                    )
                                })
                            ) : filteredDeposits.length === 0 ? (
                                <tr>
                                    <td colSpan={6} className="px-6 py-12 text-center text-white/40">
                                        <div className="flex flex-col items-center gap-2">
                                            <MagnifyingGlass size={32} weight="duotone" />
                                            <p>No deposits found</p>
                                        </div>
                                    </td>
                                </tr>
                            ) : (
                                filteredDeposits.map((deposit) => {
                                    const identity = getUserIdentity(deposit.profiles)
                                    return (
                                    <tr key={deposit.id} className="hover:bg-white/5 transition-colors group">
                                        <td className="px-6 py-4">
                                            <div className="flex items-center gap-3">
                                                <div className="w-8 h-8 rounded-full bg-gradient-to-br from-[#df2531] to-[#9a1b23] flex items-center justify-center text-white font-bold text-xs shrink-0">
                                                    {identity.initial}
                                                </div>
                                                <div className="min-w-0">
                                                    <div className="flex flex-wrap items-center gap-1.5">
                                                        <span className="text-white font-medium">{identity.primaryName}</span>
                                                        {identity.secondaryFullName && (
                                                            <span className="text-[11px] text-white/60 bg-white/5 border border-white/10 px-1.5 py-0.5 rounded">
                                                                {identity.secondaryFullName}
                                                            </span>
                                                        )}
                                                    </div>
                                                    <div className="text-xs text-white/40 truncate">
                                                        {identity.email || (identity.username ? `@${identity.username}` : 'No email')}
                                                        {identity.email && identity.username ? ` · @${identity.username}` : ''}
                                                    </div>
                                                </div>
                                            </div>
                                        </td>
                                        <td className="px-6 py-4 text-white font-bold">
                                            <div>{formatNaira(deposit.amount)}</div>
                                            <div className="text-[11px] font-normal text-white/40">
                                                {Math.floor(deposit.amount / 10).toLocaleString()} coins
                                            </div>
                                        </td>
                                        <td className="px-6 py-4">
                                            <div className="flex flex-col items-start gap-1">
                                                <button
                                                    onClick={() => setLightboxImage(deposit.proof_url)}
                                                    className="inline-flex items-center gap-1 text-[#df2531] hover:underline text-xs bg-[#df2531]/10 px-2 py-1 rounded-md border border-[#df2531]/20"
                                                >
                                                    <ImageSquare size={14} weight="duotone" />
                                                    View Proof
                                                </button>
                                                {deposit.reference && (
                                                    <span className="inline-flex items-center gap-1 text-[11px] text-white/50 font-mono">
                                                        <Receipt size={12} className="text-white/40" />
                                                        {deposit.reference}
                                                    </span>
                                                )}
                                            </div>
                                        </td>
                                        <td className="px-6 py-4">
                                            <div className="flex items-center gap-2 text-xs">
                                                <CalendarBlank size={14} className="text-white/40" />
                                                {new Date(deposit.created_at).toLocaleDateString()}
                                                <span className="text-white/30">
                                                    {new Date(deposit.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                                </span>
                                            </div>
                                        </td>
                                        <td className="px-6 py-4">
                                            <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border ${deposit.status === 'approved'
                                                ? 'bg-green-500/10 text-green-400 border-green-500/20'
                                                : deposit.status === 'rejected'
                                                    ? 'bg-red-500/10 text-red-400 border-red-500/20'
                                                    : 'bg-amber-500/10 text-amber-400 border-amber-500/20'
                                                }`}>
                                                {deposit.status === 'approved' && <CheckCircle size={12} weight="fill" />}
                                                {deposit.status === 'rejected' && <XCircle size={12} weight="fill" />}
                                                {deposit.status === 'pending' && <Clock size={12} weight="fill" />}
                                                {deposit.status.charAt(0).toUpperCase() + deposit.status.slice(1)}
                                            </span>
                                        </td>
                                        <td className="px-6 py-4 text-right">
                                            {deposit.status === 'pending' ? (
                                                <button
                                                    onClick={() => openReview(deposit)}
                                                    className="px-3 py-1.5 bg-white/10 hover:bg-white/20 text-white text-xs rounded-lg transition-colors font-medium"
                                                >
                                                    Review
                                                </button>
                                            ) : (
                                                <span className="text-white/30 text-xs italic">
                                                    {deposit.admin_notes || 'Processed'}
                                                </span>
                                            )}
                                        </td>
                                    </tr>
                                    )
                                })
                            )}
                        </tbody>
                    </table>
                </div>
            </div>

            {/* Review Modal */}
            {reviewModalOpen && selectedDeposit && (() => {
                const modalIdentity = getUserIdentity(selectedDeposit.profiles)
                return (
                <div
                    className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm"
                    onClick={closeReviewModal}
                    onKeyDown={(e) => { if (e.key === 'Escape') closeReviewModal(); }}
                    role="button"
                    tabIndex={0}
                    aria-label="Close modal"
                >
                    <div
                        className="bg-[#0a0a0f] border border-white/10 rounded-2xl w-full max-w-3xl overflow-hidden shadow-2xl"
                        onClick={e => e.stopPropagation()}
                        onKeyDown={e => e.stopPropagation()}
                        role="dialog"
                        aria-modal="true"
                    >
                        <div className="p-6 border-b border-white/10 flex justify-between items-center">
                            <h2 className="text-xl font-bold text-white">Review Deposit Request</h2>
                            <button onClick={closeReviewModal} className="text-white/40 hover:text-white">
                                <XCircle size={24} />
                            </button>
                        </div>

                        <div className="flex flex-col md:flex-row max-h-[80vh]">
                            {/* Proof Preview */}
                            <div className="w-full md:w-1/2 bg-black/50 p-4 border-b md:border-b-0 md:border-r border-white/10 flex items-center justify-center relative group min-h-[260px]">
                                <div className="relative w-full h-full min-h-[240px] rounded-lg overflow-hidden border border-white/10">
                                    <Image
                                        src={selectedDeposit.proof_url}
                                        alt="Proof of payment"
                                        fill
                                        className="object-contain"
                                        unoptimized
                                    />
                                    <button
                                        onClick={() => setLightboxImage(selectedDeposit.proof_url)}
                                        className="absolute bottom-4 right-4 bg-black/80 hover:bg-[#df2531] text-white p-2 rounded-lg opacity-0 group-hover:opacity-100 transition-all transform translate-y-2 group-hover:translate-y-0"
                                        title="Open full size"
                                    >
                                        <ArrowUpRight size={20} />
                                    </button>
                                </div>
                            </div>

                            {/* Details & Actions */}
                            <div className="w-full md:w-1/2 p-6 flex flex-col overflow-y-auto">
                                <div className="space-y-4 flex-1">
                                    <div>
                                        <label className="text-xs text-white/40 uppercase font-bold tracking-wider">User</label>
                                        <div className="flex items-start gap-2.5 mt-1">
                                            <div className="w-7 h-7 rounded-full bg-[#df2531] flex items-center justify-center text-xs font-bold text-white shrink-0 mt-0.5">
                                                {modalIdentity.initial}
                                            </div>
                                            <div className="min-w-0">
                                                <p className="text-white font-medium">
                                                    {modalIdentity.primaryName}
                                                    {modalIdentity.secondaryFullName && (
                                                        <span className="text-white/60 font-normal"> ({modalIdentity.secondaryFullName})</span>
                                                    )}
                                                </p>
                                                <p className="text-xs text-white/50 truncate">
                                                    {modalIdentity.email || 'No email'}
                                                    {modalIdentity.username ? ` · @${modalIdentity.username}` : ''}
                                                </p>
                                            </div>
                                        </div>
                                    </div>

                                    <div className="grid grid-cols-2 gap-3">
                                        <div>
                                            <label className="text-xs text-white/40 uppercase font-bold tracking-wider">Amount Declared</label>
                                            <p className="text-xl font-bold text-white mt-1">{formatNaira(selectedDeposit.amount)}</p>
                                        </div>

                                        <div>
                                            <label className="text-xs text-white/40 uppercase font-bold tracking-wider">Estimated Coins</label>
                                            <div className="flex items-center gap-1.5 mt-1 text-green-400 font-bold text-lg">
                                                <Coin size={16} weight="fill" />
                                                {Math.floor(selectedDeposit.amount / 10).toLocaleString()}
                                            </div>
                                        </div>
                                    </div>

                                    <div>
                                        <label className="text-xs text-white/40 uppercase font-bold tracking-wider">Session ID / Reference</label>
                                        <p className="text-sm text-white/80 font-mono mt-1 break-all bg-white/5 border border-white/10 rounded-lg px-3 py-2">
                                            {selectedDeposit.reference || 'Not provided (legacy)'}
                                        </p>
                                    </div>

                                    <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/20 space-y-2.5">
                                        <div className="flex items-center gap-2 text-amber-300 text-xs font-bold uppercase tracking-wider">
                                            <ShieldCheck size={15} weight="duotone" />
                                            Mandatory Verification Policy
                                        </div>
                                        <div className="space-y-2">
                                            {VERIFICATION_CHECKLIST_ITEMS.map((item) => (
                                                <label key={item.id} className="flex items-start gap-2 text-xs text-white/80 cursor-pointer select-none">
                                                    <input
                                                        type="checkbox"
                                                        checked={checks[item.id]}
                                                        onChange={(e) => setChecks(prev => ({ ...prev, [item.id]: e.target.checked }))}
                                                        className="mt-0.5 accent-[#df2531] shrink-0"
                                                    />
                                                    <span>{item.label}</span>
                                                </label>
                                            ))}
                                        </div>
                                    </div>

                                    <div className="pt-3 border-t border-white/10">
                                        <label className="block text-xs text-white/40 uppercase font-bold tracking-wider mb-2">Rejection Reason</label>
                                        <div className="flex flex-wrap gap-1.5 mb-2">
                                            {QUICK_REJECT_REASONS.map((quickReason, idx) => (
                                                <button
                                                    key={idx}
                                                    type="button"
                                                    onClick={() => setRejectReason(quickReason)}
                                                    className="text-[11px] text-left bg-white/5 hover:bg-red-500/10 border border-white/10 hover:border-red-500/30 text-white/70 hover:text-red-300 px-2 py-1 rounded-md transition-colors flex items-center gap-1"
                                                >
                                                    <Warning size={11} className="shrink-0" />
                                                    <span>
                                                        {idx === 0 ? 'Incomplete receipt' : idx === 1 ? 'Not on statement' : 'Amount mismatch'}
                                                    </span>
                                                </button>
                                            ))}
                                        </div>
                                        <textarea
                                            value={rejectReason}
                                            onChange={(e) => setRejectReason(e.target.value)}
                                            placeholder="Required only if rejecting..."
                                            className="w-full bg-white/5 border border-white/10 rounded-lg p-3 text-white text-sm focus:border-[#df2531] focus:outline-none min-h-[72px]"
                                        />
                                    </div>
                                </div>

                                <div className="flex gap-3 mt-5 pt-4 border-t border-white/10">
                                    <button
                                        onClick={handleReject}
                                        disabled={processingId === selectedDeposit.id || !rejectReason.trim()}
                                        className="flex-1 py-3 rounded-xl border border-red-500/50 text-red-400 font-bold hover:bg-red-500/10 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                                    >
                                        Reject
                                    </button>
                                    <button
                                        onClick={() => handleApprove(selectedDeposit)}
                                        disabled={processingId === selectedDeposit.id || !allChecksConfirmed}
                                        title={!allChecksConfirmed ? 'Complete all verification checks first' : undefined}
                                        className="flex-1 py-3 rounded-xl bg-green-500 hover:bg-green-600 text-white font-bold shadow-lg shadow-green-500/20 disabled:opacity-50 disabled:cursor-not-allowed transition-all"
                                    >
                                        {processingId === selectedDeposit.id ? 'Processing...' : 'Approve & Credit'}
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
                )
            })()}

            {/* Lightbox Modal */}
            {lightboxImage && (
                <div
                    className="fixed inset-0 z-[200] flex items-center justify-center bg-black/95 backdrop-blur-md p-4"
                    onClick={() => setLightboxImage(null)}
                    onKeyDown={(e) => { if (e.key === 'Escape') setLightboxImage(null); }}
                    role="button"
                    tabIndex={0}
                    aria-label="Close lightbox"
                >
                    <button
                        onClick={() => setLightboxImage(null)}
                        className="absolute top-6 right-6 text-white/60 hover:text-white transition-colors"
                    >
                        <XCircle size={40} weight="fill" />
                    </button>
                    <div className="relative w-full h-full max-w-5xl max-h-[90vh]" onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()} role="presentation">
                        <Image
                            src={lightboxImage}
                            alt="Proof of payment full size"
                            fill
                            className="object-contain"
                            unoptimized
                        />
                    </div>
                </div>
            )}
        </div>
    )
}

interface CoinProps {
    size: number
    weight?: string | number
    className?: string
}

function Coin({ size, weight: _weight, className }: CoinProps) {
    return (
        <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} fill="currentColor" viewBox="0 0 256 256" className={className}>
            <path d="M128,24A104,104,0,1,0,232,128,104.11,104.11,0,0,0,128,24Zm0,192a88,88,0,1,1,88-88A88.1,88.1,0,0,1,128,216Z"></path>
        </svg>
    )
}
