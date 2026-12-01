'use client'

import { Eye, EyeSlash, Envelope, Lock, User, SpinnerGap, GoogleLogo, UserCircle, Briefcase, Check, X } from '@phosphor-icons/react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { useState, useCallback, useEffect, ReactNode, Suspense } from 'react'
import { Button } from '@/components/ui/button'
import { createClient } from '@/lib/supabase/client'
import { isValidUsername } from '@/lib/talent-url'

type UserRole = 'client' | 'talent'

// Email validation regex
const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

// Password requirements
interface PasswordRequirements {
    minLength: boolean
    hasUppercase: boolean
    hasLowercase: boolean
    hasNumber: boolean
}

const checkPasswordStrength = (password: string): PasswordRequirements => {
    return {
        minLength: password.length >= 8,
        hasUppercase: /[A-Z]/.test(password),
        hasLowercase: /[a-z]/.test(password),
        hasNumber: /[0-9]/.test(password),
    }
}

const isPasswordStrong = (requirements: PasswordRequirements): boolean => {
    return Object.values(requirements).every(req => req === true)
}

const CLIENT_HIGHLIGHTS = [
    'Browse verified talent profiles, photos, and service menus',
    'Book appointments, message talent privately, and save favorites',
    'Unlock exclusive media and send gifts using your Nego wallet',
]

const TALENT_HIGHLIGHTS = [
    'Build a public profile with your own custom link (/t/username)',
    'Set your service menu, rates, media gallery, and availability',
    'Accept bookings, receive gifts & unlocks, and withdraw earnings',
]

function RegisterFormContent() {
    const router = useRouter()
    const searchParams = useSearchParams()
    const roleParam = searchParams.get('role')
    const initialRole: UserRole | null =
        roleParam === 'client' || roleParam === 'talent' ? roleParam : null

    const [step, setStep] = useState(1)
    const [role, setRole] = useState<UserRole | null>(initialRole)
    const [name, setName] = useState('')
    const [username, setUsername] = useState('')
    const [email, setEmail] = useState('')
    const [password, setPassword] = useState('')
    const [gender, setGender] = useState<'male' | 'female' | 'other' | ''>('')
    const [showPassword, setShowPassword] = useState(false)
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState<string | ReactNode>('')

    // Validation states
    const [nameError, setNameError] = useState('')
    const [nameValid, setNameValid] = useState(false)
    const [usernameError, setUsernameError] = useState('')
    const [usernameValid, setUsernameValid] = useState(false)
    const [checkingUsername, setCheckingUsername] = useState(false)
    const [emailError, setEmailError] = useState('')
    const [emailValid, setEmailValid] = useState(false)
    const [passwordRequirements, setPasswordRequirements] = useState<PasswordRequirements>({
        minLength: false,
        hasUppercase: false,
        hasLowercase: false,
        hasNumber: false,
    })

    // Validate name
    const validateName = useCallback((value: string) => {
        const trimmed = value.trim()
        if (!trimmed) {
            setNameError('')
            setNameValid(false)
            return false
        }
        if (trimmed.length < 2) {
            setNameError('Name must be at least 2 characters')
            setNameValid(false)
            return false
        }
        if (trimmed.length > 100) {
            setNameError('Name must be 100 characters or less')
            setNameValid(false)
            return false
        }
        setNameError('')
        setNameValid(true)
        return true
    }, [])

    // Validate username (for talents only)
    const validateUsername = useCallback(async (value: string) => {
        const trimmed = value.trim().toLowerCase()

        if (role !== 'talent') {
            setUsernameError('')
            setUsernameValid(true)
            return true
        }

        if (!trimmed) {
            setUsernameError('Username is required for talents')
            setUsernameValid(false)
            return false
        }

        if (trimmed.length < 3) {
            setUsernameError('Username must be at least 3 characters')
            setUsernameValid(false)
            return false
        }
        if (trimmed.length > 30) {
            setUsernameError('Username must be 30 characters or less')
            setUsernameValid(false)
            return false
        }
        if (!isValidUsername(trimmed)) {
            setUsernameError('Username must contain at least one letter or number and use only lowercase letters, numbers, hyphens, and underscores')
            setUsernameValid(false)
            return false
        }

        // Check if username or talent profile slug is already taken
        setCheckingUsername(true)
        try {
            const supabase = createClient()
            const { data, error: queryError } = await supabase
                .from('profiles')
                .select('id')
                .or(`username.eq.${trimmed},and(role.eq.talent,slug.eq.${trimmed})`)
                .limit(1)

            if (queryError) {
                throw queryError
            }

            if (data && data.length > 0) {
                setUsernameError('This username is already taken')
                setUsernameValid(false)
                return false
            }

            setUsernameError('')
            setUsernameValid(true)
            return true
        } catch (err) {
            console.error('[Register] Error checking username:', err)
            setUsernameError('Failed to check username availability')
            setUsernameValid(false)
            return false
        } finally {
            setCheckingUsername(false)
        }
    }, [role])

    // Validate email
    const validateEmail = useCallback((value: string) => {
        const normalized = value.trim().toLowerCase()
        if (!normalized) {
            setEmailError('')
            setEmailValid(false)
            return false
        }
        if (!emailRegex.test(normalized)) {
            setEmailError('Please enter a valid email address')
            setEmailValid(false)
            return false
        }
        setEmailError('')
        setEmailValid(true)
        return true
    }, [])

    const handleNameChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const value = e.target.value
        setName(value)
        validateName(value)
    }

    const handleUsernameChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const value = e.target.value
        // Only allow lowercase, numbers, hyphens, and underscores
        const sanitized = value.toLowerCase().replace(/[^a-z0-9_-]/g, '')
        setUsername(sanitized)
    }

    // Debounce username validation
    useEffect(() => {
        if (role === 'talent') {
            if (!username) {
                setUsernameError('')
                setUsernameValid(false)
                return
            }
            setUsernameValid(false)
            const timer = setTimeout(() => {
                validateUsername(username)
            }, 500)
            return () => clearTimeout(timer)
        } else {
            setUsernameError('')
            setUsernameValid(true)
        }
    }, [username, role, validateUsername])

    const handleEmailChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const value = e.target.value
        setEmail(value)
        validateEmail(value)
    }

    const handlePasswordChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const value = e.target.value
        setPassword(value)
        setPasswordRequirements(checkPasswordStrength(value))
    }

    const handleRegister = async (e: React.FormEvent) => {
        e.preventDefault()
        if (!role) {
            setStep(1)
            return
        }

        setLoading(true)
        setError('')

        // Read live DOM values as a fallback in case browser/OS autofill set the
        // input's value without firing React's onChange, leaving state stale.
        const form = e.currentTarget as HTMLFormElement
        const liveName = (form.elements.namedItem('register-name') as HTMLInputElement)?.value ?? name
        const liveEmail = (form.elements.namedItem('register-email') as HTMLInputElement)?.value ?? email
        const livePassword = (form.elements.namedItem('register-password') as HTMLInputElement)?.value ?? password
        const liveUsernameRaw = (form.elements.namedItem('register-username') as HTMLInputElement)?.value ?? username
        const liveUsername = liveUsernameRaw.trim().toLowerCase()

        if (liveName !== name) setName(liveName)
        if (liveEmail !== email) setEmail(liveEmail)
        if (livePassword !== password) setPassword(livePassword)
        if (role === 'talent' && liveUsername !== username) setUsername(liveUsername)

        // Validate all fields using the live values
        const nameValidated = validateName(liveName)
        const emailValidated = validateEmail(liveEmail)
        const passwordStrong = isPasswordStrong(checkPasswordStrength(livePassword))
        const usernameValidated = role === 'talent' ? await validateUsername(liveUsername) : true
        const genderValidated = role === 'talent' ? !!gender : true

        if (!nameValidated || !emailValidated || !passwordStrong || !usernameValidated || !genderValidated) {
            setError(role === 'talent' && !genderValidated ? 'Please select your gender' : 'Please fix the errors in the form before submitting')
            setLoading(false)
            return
        }

        try {
            const supabase = createClient()

            // Sign up with role in metadata - DB trigger and create-profile API enforce the chosen role
            const { data, error: signUpError } = await supabase.auth.signUp({
                email: liveEmail.trim().toLowerCase(),
                password: livePassword,
                options: {
                    data: {
                        full_name: liveName.trim(),
                        role: role,
                        username: role === 'talent' ? liveUsername : null,
                        gender: role === 'talent' ? gender : null,
                    },
                },
            })

            if (signUpError) {
                if (signUpError.message.includes('already registered') || signUpError.message.includes('already exists')) {
                    throw new Error('An account with this email already exists. Please sign in instead.')
                }
                if (signUpError.message.includes('redirect_to') || signUpError.message.includes('redirect')) {
                    console.error('[Register] Redirect URL error:', signUpError)
                    throw new Error('Registration failed due to configuration error. Please contact support.')
                }
                if (signUpError.message.includes('Database error') || signUpError.status === 500) {
                    console.error('[Register] Database error:', signUpError)
                    throw new Error('Registration failed. Please try again or contact support if the issue persists.')
                }
                if (signUpError.status === 429 || signUpError.message.toLowerCase().includes('too many requests')) {
                    throw new Error('Too many registration attempts. Please wait a few minutes before trying again.')
                }

                throw signUpError
            }

            // Enforce role, profile fields, wallet, and notification preferences server-side when session is active
            let resolvedRole: string = role
            if (data.user && data.session) {
                const createProfileResponse = await fetch('/api/auth/create-profile', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                    },
                    body: JSON.stringify({
                        role: role,
                        displayName: liveName.trim(),
                        fullName: liveName.trim(),
                        username: role === 'talent' ? liveUsername : null,
                        gender: role === 'talent' ? gender : null,
                    }),
                })

                const profilePayload = (await createProfileResponse.json().catch(() => ({}))) as {
                    role?: string
                    error?: string
                }

                if (!createProfileResponse.ok) {
                    throw new Error(
                        profilePayload.error ||
                        'Account created, but we could not finish setting up your profile role. Please try again.'
                    )
                }

                resolvedRole = profilePayload.role ?? role
            }

            // Redirect based on session status and enforced role
            if (data.user && data.session) {
                if ('Notification' in window && Notification.permission === 'default') {
                    Notification.requestPermission().catch(() => {})
                }

                if (resolvedRole === 'talent') {
                    router.push('/dashboard/talent')
                    router.refresh()
                } else {
                    router.push('/dashboard')
                    router.refresh()
                }
            } else if (data.user && !data.session) {
                setError('Account created! Please check your email to confirm, then sign in.')
                setTimeout(() => {
                    router.push('/login')
                }, 2000)
            }
        } catch (err: unknown) {
            const errorMessage = err instanceof Error ? err.message : 'An error occurred while creating your account. Please try again.'

            if (errorMessage.includes('Too many registration attempts')) {
                const adminLink = role === 'talent'
                    ? 'https://forms.gle/mL529dqZpqebthLB7'
                    : 'https://forms.gle/AcY6RA2jTMDtU3ci9'

                setError(
                    <div className="flex flex-col gap-1">
                        <span>{errorMessage}</span>
                        <span className="text-red-300 mt-1">
                            Alternatively, we can register you on your behalf. Please fill out{' '}
                            <a href={adminLink} target="_blank" rel="noopener noreferrer" className="text-white underline hover:text-[#df2531] transition-colors">
                                this form
                            </a>.
                        </span>
                    </div>
                )
            } else {
                setError(errorMessage)
            }
        } finally {
            setLoading(false)
        }
    }

    const handleGoogleSignup = async () => {
        if (!role) {
            setStep(1)
            return
        }

        setError('')
        setLoading(true)

        // Persist the selected role across localStorage, cookie, and callback query param
        localStorage.setItem('pending_oauth_role', role)
        const secureFlag = window.location.protocol === 'https:' ? '; Secure' : ''
        document.cookie = `pending_oauth_role=${encodeURIComponent(role)}; Path=/; Max-Age=600; SameSite=Lax${secureFlag}`

        const supabase = createClient()
        const redirectUrl = `${window.location.origin}/auth/callback?role=${encodeURIComponent(role)}`

        const { error: oauthError } = await supabase.auth.signInWithOAuth({
            provider: 'google',
            options: {
                redirectTo: redirectUrl,
                queryParams: {
                    access_type: 'offline',
                    prompt: 'consent',
                },
            },
        })

        if (oauthError) {
            setLoading(false)
            if (oauthError.status === 429 || oauthError.message.toLowerCase().includes('too many requests')) {
                const adminLink = role === 'talent'
                    ? 'https://forms.gle/mL529dqZpqebthLB7'
                    : 'https://forms.gle/AcY6RA2jTMDtU3ci9'

                setError(
                    <div className="flex flex-col gap-1">
                        <span>Too many registration attempts. Please wait a few minutes before trying again.</span>
                        <span className="text-red-300 mt-1">
                            Alternatively, we can register you on your behalf. Please fill out{' '}
                            <a href={adminLink} target="_blank" rel="noopener noreferrer" className="text-white underline hover:text-[#df2531] transition-colors">
                                this form
                            </a>.
                        </span>
                    </div>
                )
            } else {
                setError(oauthError.message)
            }
        }
    }

    const passwordStrong = isPasswordStrong(passwordRequirements)

    return (
        <main className="min-h-screen bg-black flex items-center justify-center p-4 pt-20">
            {/* Background effects */}
            <div className="absolute inset-0 overflow-hidden">
                <div className="absolute top-1/4 right-1/4 w-96 h-96 bg-[#df2531]/10 rounded-full blur-[150px]" />
                <div className="absolute bottom-1/4 left-1/4 w-72 h-72 bg-[#df2531]/5 rounded-full blur-[120px]" />
            </div>

            <div className={`relative w-full ${step === 1 || !role ? 'max-w-lg' : 'max-w-md'}`}>
                {/* Logo */}
                <Link href="/" className="flex justify-center mb-8 animate-fade-in-up" aria-label="Nego home">
                    <span className="text-3xl logo-font">
                        <span className="text-white">NEGO</span>
                        <span className="text-[#df2531]">.</span>
                    </span>
                </Link>

                {/* Card */}
                <div className="bg-white/5 backdrop-blur-xl rounded-3xl p-8 border border-white/10">
                    {step === 1 || !role ? (
                        <div className="animate-fade-in-up" style={{ animationDelay: '0.1s' }}>
                            {/* Step 1: Choose Role */}
                            <div className="text-center mb-8">
                                <h1 className="text-2xl font-bold text-white mb-2">Join Nego</h1>
                                <p className="text-white/50 text-sm">Select the account type that fits how you want to use Nego</p>
                            </div>

                            <div className="space-y-4 mb-6">
                                {/* Client option */}
                                <button
                                    type="button"
                                    onClick={() => setRole('client')}
                                    className={`w-full p-5 rounded-2xl border-2 transition-all duration-300 text-left ${role === 'client'
                                        ? 'border-[#df2531] bg-[#df2531]/10'
                                        : 'border-white/10 bg-white/5 hover:border-white/20'
                                        }`}
                                    aria-label="Select client role"
                                    aria-pressed={role === 'client'}
                                >
                                    <div className="flex items-start justify-between gap-3 mb-3">
                                        <div className="flex items-start gap-3.5">
                                            <div className={`w-11 h-11 rounded-full shrink-0 flex items-center justify-center ${role === 'client' ? 'bg-[#df2531]' : 'bg-white/10'
                                                }`}>
                                                <UserCircle size={22} weight="duotone" className="text-white" aria-hidden="true" />
                                            </div>
                                            <div>
                                                <span className="inline-block text-[11px] font-semibold uppercase tracking-wider text-white/60 bg-white/10 px-2 py-0.5 rounded-full mb-1.5">
                                                    For Booking
                                                </span>
                                                <h3 className="text-white font-semibold text-base">I&apos;m a Client</h3>
                                                <p className="text-white/60 text-sm mt-0.5">
                                                    Looking to discover, connect with, and book verified talent.
                                                </p>
                                            </div>
                                        </div>
                                        <span
                                            className={`w-5 h-5 rounded-full shrink-0 mt-1 flex items-center justify-center border transition-colors ${role === 'client'
                                                ? 'border-[#df2531] bg-[#df2531]'
                                                : 'border-white/30 bg-transparent'
                                                }`}
                                            aria-hidden="true"
                                        >
                                            {role === 'client' && <Check size={12} weight="bold" className="text-white" />}
                                        </span>
                                    </div>
                                    <ul className="space-y-1.5 pl-14 text-xs text-white/60">
                                        {CLIENT_HIGHLIGHTS.map((item) => (
                                            <li key={item} className="flex items-start gap-2">
                                                <Check size={14} className="text-[#df2531] shrink-0 mt-0.5" aria-hidden="true" />
                                                <span>{item}</span>
                                            </li>
                                        ))}
                                    </ul>
                                </button>

                                {/* Talent option */}
                                <button
                                    type="button"
                                    onClick={() => setRole('talent')}
                                    className={`w-full p-5 rounded-2xl border-2 transition-all duration-300 text-left ${role === 'talent'
                                        ? 'border-[#df2531] bg-[#df2531]/10'
                                        : 'border-white/10 bg-white/5 hover:border-white/20'
                                        }`}
                                    aria-label="Select talent role"
                                    aria-pressed={role === 'talent'}
                                >
                                    <div className="flex items-start justify-between gap-3 mb-3">
                                        <div className="flex items-start gap-3.5">
                                            <div className={`w-11 h-11 rounded-full shrink-0 flex items-center justify-center ${role === 'talent' ? 'bg-[#df2531]' : 'bg-white/10'
                                                }`}>
                                                <Briefcase size={22} weight="duotone" className="text-white" aria-hidden="true" />
                                            </div>
                                            <div>
                                                <span className="inline-block text-[11px] font-semibold uppercase tracking-wider text-white/60 bg-white/10 px-2 py-0.5 rounded-full mb-1.5">
                                                    For Earning
                                                </span>
                                                <h3 className="text-white font-semibold text-base">I&apos;m a Talent</h3>
                                                <p className="text-white/60 text-sm mt-0.5">
                                                    Offering companionship, event appearances, or exclusive content.
                                                </p>
                                            </div>
                                        </div>
                                        <span
                                            className={`w-5 h-5 rounded-full shrink-0 mt-1 flex items-center justify-center border transition-colors ${role === 'talent'
                                                ? 'border-[#df2531] bg-[#df2531]'
                                                : 'border-white/30 bg-transparent'
                                                }`}
                                            aria-hidden="true"
                                        >
                                            {role === 'talent' && <Check size={12} weight="bold" className="text-white" />}
                                        </span>
                                    </div>
                                    <ul className="space-y-1.5 pl-14 text-xs text-white/60">
                                        {TALENT_HIGHLIGHTS.map((item) => (
                                            <li key={item} className="flex items-start gap-2">
                                                <Check size={14} className="text-[#df2531] shrink-0 mt-0.5" aria-hidden="true" />
                                                <span>{item}</span>
                                            </li>
                                        ))}
                                    </ul>
                                </button>
                            </div>

                            <p className="text-center text-white/45 text-xs mb-6 leading-relaxed">
                                Not sure which to choose? Pick <span className="text-white/80 font-medium">Client</span> to browse and book others, or <span className="text-white/80 font-medium">Talent</span> to list your services and get booked.
                            </p>

                            <Button
                                type="button"
                                onClick={() => {
                                    if (role) {
                                        setError('')
                                        setStep(2)
                                    }
                                }}
                                disabled={!role}
                                className="w-full bg-[#df2531] hover:bg-[#c41f2a] text-white font-bold py-3 rounded-xl disabled:opacity-40"
                                aria-label="Continue to registration form"
                            >
                                {!role
                                    ? 'Select an account type to continue'
                                    : role === 'client'
                                        ? 'Continue as a Client'
                                        : 'Continue as a Talent'}
                            </Button>
                        </div>
                    ) : (
                        <div className="animate-fade-in-up" style={{ animationDelay: '0.2s' }}>
                            {/* Step 2: Registration Form */}
                            <div className="text-center mb-8">
                                <button
                                    type="button"
                                    onClick={() => {
                                        setError('')
                                        setStep(1)
                                    }}
                                    className="text-white/50 text-sm hover:text-white mb-4 flex items-center justify-center gap-1 mx-auto transition-colors"
                                    aria-label="Go back to role selection"
                                >
                                    ← Change account type
                                </button>
                                <h1 className="text-2xl font-bold text-white mb-3">Create Account</h1>
                                <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#df2531]/15 border border-[#df2531]/30 text-white text-xs font-medium">
                                    {role === 'talent' ? (
                                        <Briefcase size={14} weight="duotone" className="text-[#df2531]" aria-hidden="true" />
                                    ) : (
                                        <UserCircle size={14} weight="duotone" className="text-[#df2531]" aria-hidden="true" />
                                    )}
                                    <span>{role === 'talent' ? 'Talent Account' : 'Client Account'}</span>
                                </div>
                            </div>

                            {/* Error message */}
                            {error && (
                                <div className="mb-6 p-4 rounded-xl bg-red-500/10 border border-red-500/20 text-red-400 text-sm flex items-start gap-3" role="alert">
                                    <X size={20} className="shrink-0 mt-0.5" aria-hidden="true" />
                                    <div className="flex-1">{error}</div>
                                </div>
                            )}

                            {/* Form */}
                            <form onSubmit={handleRegister} noValidate className="space-y-5">
                                {/* Name */}
                                <div>
                                    <label htmlFor="register-name" className="block text-white/70 text-sm mb-2">
                                        Full Name
                                    </label>
                                    <div className="relative">
                                        <User className="absolute left-4 top-1/2 -translate-y-1/2 text-white/40" size={18} aria-hidden="true" />
                                        <input
                                            id="register-name"
                                            type="text"
                                            value={name}
                                            onChange={handleNameChange}
                                            onBlur={(e) => validateName(e.target.value)}
                                            placeholder="John Doe"
                                            autoComplete="name"
                                            required
                                            aria-label="Full name"
                                            aria-invalid={nameError ? 'true' : 'false'}
                                            aria-describedby={nameError ? 'name-error' : undefined}
                                            className={`w-full bg-white/5 border rounded-xl pl-12 pr-12 py-3 text-white placeholder:text-white/30 focus:outline-none transition-colors ${nameError
                                                ? 'border-red-500/50 focus:border-red-500'
                                                : nameValid
                                                    ? 'border-green-500/50 focus:border-green-500'
                                                    : 'border-white/10 focus:border-[#df2531]/50'
                                                }`}
                                        />
                                        {nameValid && (
                                            <div className="absolute right-4 top-1/2 -translate-y-1/2">
                                                <Check size={18} className="text-green-400" aria-hidden="true" />
                                            </div>
                                        )}
                                        {nameError && (
                                            <div className="absolute right-4 top-1/2 -translate-y-1/2">
                                                <X size={18} className="text-red-400" aria-hidden="true" />
                                            </div>
                                        )}
                                    </div>
                                    {nameError && (
                                        <p id="name-error" className="text-red-400 text-xs mt-1" role="alert">
                                            {nameError}
                                        </p>
                                    )}
                                    {!nameError && nameValid && (
                                        <p className="text-green-400 text-xs mt-1 flex items-center gap-1">
                                            <Check size={14} aria-hidden="true" />
                                            Name looks good
                                        </p>
                                    )}
                                </div>

                                {/* Username (for talents only) */}
                                {role === 'talent' && (
                                    <div>
                                        <label htmlFor="register-username" className="block text-white/70 text-sm mb-2">
                                            Username <span className="text-red-400" aria-label="required">*</span>
                                        </label>
                                        <div className="relative">
                                            <span className="absolute left-4 top-1/2 -translate-y-1/2 text-white/40 text-sm" aria-hidden="true">@</span>
                                            <input
                                                id="register-username"
                                                type="text"
                                                value={username}
                                                onChange={handleUsernameChange}
                                                placeholder="your-username"
                                                autoComplete="username"
                                                required
                                                aria-label="Username"
                                                aria-invalid={usernameError ? 'true' : 'false'}
                                                aria-describedby={usernameError ? 'username-error' : 'username-help'}
                                                className={`w-full bg-white/5 border rounded-xl pl-10 pr-12 py-3 text-white placeholder:text-white/30 focus:outline-none transition-colors ${usernameError
                                                    ? 'border-red-500/50 focus:border-red-500'
                                                    : usernameValid
                                                        ? 'border-green-500/50 focus:border-green-500'
                                                        : 'border-white/10 focus:border-[#df2531]/50'
                                                    }`}
                                            />
                                            {checkingUsername && (
                                                <div className="absolute right-4 top-1/2 -translate-y-1/2">
                                                    <SpinnerGap size={18} className="animate-spin text-white/40" aria-hidden="true" />
                                                </div>
                                            )}
                                            {!checkingUsername && usernameValid && (
                                                <div className="absolute right-4 top-1/2 -translate-y-1/2">
                                                    <Check size={18} className="text-green-400" aria-hidden="true" />
                                                </div>
                                            )}
                                            {!checkingUsername && usernameError && (
                                                <div className="absolute right-4 top-1/2 -translate-y-1/2">
                                                    <X size={18} className="text-red-400" aria-hidden="true" />
                                                </div>
                                            )}
                                        </div>
                                        {usernameError && (
                                            <p id="username-error" className="text-red-400 text-xs mt-1" role="alert">
                                                {usernameError}
                                            </p>
                                        )}
                                        {!usernameError && usernameValid && (
                                            <p className="text-green-400 text-xs mt-1 flex items-center gap-1">
                                                <Check size={14} aria-hidden="true" />
                                                Username available
                                            </p>
                                        )}
                                        <p id="username-help" className="text-white/40 text-xs mt-1">
                                            3-30 characters, lowercase letters, numbers, hyphens, and underscores only. This will be your profile URL.
                                        </p>
                                    </div>
                                )}

                                {/* Gender (for talents only) */}
                                {role === 'talent' && (
                                    <div>
                                        <label className="block text-white/70 text-sm mb-3">
                                            Gender <span className="text-red-400" aria-label="required">*</span>
                                        </label>
                                        <div className="grid grid-cols-3 gap-3">
                                            {(['male', 'female', 'other'] as const).map((g) => (
                                                <button
                                                    key={g}
                                                    type="button"
                                                    onClick={() => setGender(g)}
                                                    className={`py-2.5 rounded-xl border text-sm font-medium transition-all ${gender === g
                                                        ? 'border-[#df2531] bg-[#df2531]/10 text-white'
                                                        : 'border-white/10 bg-white/5 text-white/50 hover:border-white/20'
                                                        }`}
                                                >
                                                    {g.charAt(0).toUpperCase() + g.slice(1)}
                                                </button>
                                            ))}
                                        </div>
                                    </div>
                                )}

                                {/* Email */}
                                <div>
                                    <label htmlFor="register-email" className="block text-white/70 text-sm mb-2">
                                        Email
                                    </label>
                                    <div className="relative">
                                        <Envelope className="absolute left-4 top-1/2 -translate-y-1/2 text-white/40" size={18} aria-hidden="true" />
                                        <input
                                            id="register-email"
                                            type="email"
                                            value={email}
                                            onChange={handleEmailChange}
                                            onBlur={(e) => validateEmail(e.target.value)}
                                            placeholder="you@example.com"
                                            autoComplete="email"
                                            required
                                            aria-label="Email address"
                                            aria-invalid={emailError ? 'true' : 'false'}
                                            aria-describedby={emailError ? 'email-error' : undefined}
                                            className={`w-full bg-white/5 border rounded-xl pl-12 pr-12 py-3 text-white placeholder:text-white/30 focus:outline-none transition-colors ${emailError
                                                ? 'border-red-500/50 focus:border-red-500'
                                                : emailValid
                                                    ? 'border-green-500/50 focus:border-green-500'
                                                    : 'border-white/10 focus:border-[#df2531]/50'
                                                }`}
                                        />
                                        {emailValid && (
                                            <div className="absolute right-4 top-1/2 -translate-y-1/2">
                                                <Check size={18} className="text-green-400" aria-hidden="true" />
                                            </div>
                                        )}
                                        {emailError && (
                                            <div className="absolute right-4 top-1/2 -translate-y-1/2">
                                                <X size={18} className="text-red-400" aria-hidden="true" />
                                            </div>
                                        )}
                                    </div>
                                    {emailError && (
                                        <p id="email-error" className="text-red-400 text-xs mt-1" role="alert">
                                            {emailError}
                                        </p>
                                    )}
                                </div>

                                {/* Password */}
                                <div>
                                    <label htmlFor="register-password" className="block text-white/70 text-sm mb-2">
                                        Password
                                    </label>
                                    <div className="relative">
                                        <Lock className="absolute left-4 top-1/2 -translate-y-1/2 text-white/40" size={18} aria-hidden="true" />
                                        <input
                                            id="register-password"
                                            type={showPassword ? 'text' : 'password'}
                                            value={password}
                                            onChange={handlePasswordChange}
                                            onBlur={(e) => setPasswordRequirements(checkPasswordStrength(e.target.value))}
                                            placeholder="Create a strong password"
                                            autoComplete="new-password"
                                            required
                                            aria-label="Password"
                                            aria-describedby="password-requirements"
                                            className={`w-full bg-white/5 border rounded-xl pl-12 pr-12 py-3 text-white placeholder:text-white/30 focus:outline-none transition-colors ${password && !passwordStrong
                                                ? 'border-amber-500/50 focus:border-amber-500'
                                                : passwordStrong
                                                    ? 'border-green-500/50 focus:border-green-500'
                                                    : 'border-white/10 focus:border-[#df2531]/50'
                                                }`}
                                        />
                                        <button
                                            type="button"
                                            onClick={() => setShowPassword(!showPassword)}
                                            className="absolute right-4 top-1/2 -translate-y-1/2 text-white/40 hover:text-white transition-colors"
                                            aria-label={showPassword ? 'Hide password' : 'Show password'}
                                        >
                                            {showPassword ? <EyeSlash size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
                                        </button>
                                    </div>

                                    {/* Password requirements */}
                                    {password && (
                                        <div id="password-requirements" className="mt-2 space-y-1.5">
                                            <p className="text-white/50 text-xs mb-2">Password requirements:</p>
                                            <div className="flex items-center gap-2 text-xs">
                                                {passwordRequirements.minLength ? (
                                                    <Check size={14} className="text-green-400 shrink-0" aria-hidden="true" />
                                                ) : (
                                                    <X size={14} className="text-red-400 shrink-0" aria-hidden="true" />
                                                )}
                                                <span className={passwordRequirements.minLength ? 'text-green-400' : 'text-white/50'}>
                                                    At least 8 characters
                                                </span>
                                            </div>
                                            <div className="flex items-center gap-2 text-xs">
                                                {passwordRequirements.hasUppercase ? (
                                                    <Check size={14} className="text-green-400 shrink-0" aria-hidden="true" />
                                                ) : (
                                                    <X size={14} className="text-red-400 shrink-0" aria-hidden="true" />
                                                )}
                                                <span className={passwordRequirements.hasUppercase ? 'text-green-400' : 'text-white/50'}>
                                                    One uppercase letter
                                                </span>
                                            </div>
                                            <div className="flex items-center gap-2 text-xs">
                                                {passwordRequirements.hasLowercase ? (
                                                    <Check size={14} className="text-green-400 shrink-0" aria-hidden="true" />
                                                ) : (
                                                    <X size={14} className="text-red-400 shrink-0" aria-hidden="true" />
                                                )}
                                                <span className={passwordRequirements.hasLowercase ? 'text-green-400' : 'text-white/50'}>
                                                    One lowercase letter
                                                </span>
                                            </div>
                                            <div className="flex items-center gap-2 text-xs">
                                                {passwordRequirements.hasNumber ? (
                                                    <Check size={14} className="text-green-400 shrink-0" aria-hidden="true" />
                                                ) : (
                                                    <X size={14} className="text-red-400 shrink-0" aria-hidden="true" />
                                                )}
                                                <span className={passwordRequirements.hasNumber ? 'text-green-400' : 'text-white/50'}>
                                                    One number
                                                </span>
                                            </div>
                                        </div>
                                    )}
                                </div>

                                {/* Terms */}
                                <p className="text-white/40 text-xs">
                                    By creating an account, you agree to our{' '}
                                    <Link href="/terms" className="text-[#df2531] hover:underline">Terms of Service</Link>
                                    {' '}and{' '}
                                    <Link href="/privacy" className="text-[#df2531] hover:underline">Privacy Policy</Link>
                                </p>

                                {/* Submit button */}
                                <Button
                                    type="submit"
                                    disabled={loading || checkingUsername || (role === 'talent' && (!usernameValid || !gender))}
                                    className="w-full bg-[#df2531] hover:bg-[#c41f2a] text-white font-bold py-3 rounded-xl transition-all duration-300 disabled:opacity-50"
                                    aria-label={role === 'talent' ? 'Create talent account' : 'Create client account'}
                                >
                                    {loading ? (
                                        <>
                                            <SpinnerGap size={20} className="animate-spin mr-2" aria-hidden="true" />
                                            <span className="sr-only">Creating account...</span>
                                            Creating account...
                                        </>
                                    ) : (
                                        role === 'talent' ? 'Create Talent Account' : 'Create Client Account'
                                    )}
                                </Button>
                            </form>

                            {/* Divider */}
                            <div className="flex items-center gap-4 my-6" aria-hidden="true">
                                <div className="flex-1 h-px bg-white/10" />
                                <span className="text-white/30 text-sm">or</span>
                                <div className="flex-1 h-px bg-white/10" />
                            </div>

                            {/* Google signup */}
                            <Button
                                type="button"
                                onClick={handleGoogleSignup}
                                disabled={loading}
                                className="w-full bg-white/5 hover:bg-white/10 text-white border border-white/10 py-3 rounded-xl transition-all duration-300 flex items-center justify-center gap-3"
                                aria-label={role === 'talent' ? 'Continue with Google as Talent' : 'Continue with Google as Client'}
                            >
                                <GoogleLogo size={20} weight="bold" aria-hidden="true" />
                                {role === 'talent' ? 'Continue with Google as Talent' : 'Continue with Google as Client'}
                            </Button>
                        </div>
                    )}

                    {/* Login link */}
                    <p className="text-center text-white/50 text-sm mt-6">
                        Already have an account?{' '}
                        <Link href="/login" className="text-[#df2531] hover:underline" aria-label="Sign in">
                            Sign in
                        </Link>
                    </p>
                </div>
            </div>
        </main>
    )
}

export default function RegisterPage() {
    return (
        <Suspense fallback={
            <main className="min-h-screen bg-black flex items-center justify-center p-4 pt-20">
                <div className="relative w-full max-w-lg">
                    <div className="flex justify-center mb-8">
                        <span className="text-3xl logo-font">
                            <span className="text-white">NEGO</span>
                            <span className="text-[#df2531]">.</span>
                        </span>
                    </div>
                    <div className="bg-white/5 backdrop-blur-xl rounded-3xl p-8 border border-white/10">
                        <div className="flex items-center justify-center py-8">
                            <SpinnerGap size={32} className="animate-spin text-[#df2531]" />
                        </div>
                    </div>
                </div>
            </main>
        }>
            <RegisterFormContent />
        </Suspense>
    )
}
