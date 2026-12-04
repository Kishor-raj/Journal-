import { useState, useEffect, useRef } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { register, resendVerification } from '../../services/authService'
import apiClient from '../../services/apiClient'
import { isValidEmail } from '../../utils/validation'
import {
  AuthSplitLayout,
  triggerCardShake,
  useRipple,
  UserIcon,
  EmailIcon,
  LockIcon,
  ShieldCheckIcon,
  EyeIcon,
  EyeOffIcon,
  GoogleIcon,
  ArrowIcon,
  CheckIcon,
  GOOGLE_AUTH_URL,
} from './AuthSplitShell'

function evaluatePasswordStrength(pwd) {
  const hasLen = pwd.length >= 8
  const hasCase = /[a-z]/.test(pwd) && /[A-Z]/.test(pwd)
  const hasNum = /\d/.test(pwd)
  const score = (hasLen ? 1 : 0) + (hasCase ? 1 : 0) + (hasNum ? 1 : 0)

  let label = 'Use at least 8 characters'
  let labelColor = ''
  if (pwd) {
    if (score <= 1) {
      label = 'Weak password'
      labelColor = 'var(--lp-danger)'
    } else if (score === 2) {
      label = 'Good password'
      labelColor = 'var(--lp-gold-deep)'
    } else {
      label = 'Strong password'
      labelColor = '#2e7d4f'
    }
  }

  return { hasLen, hasCase, hasNum, score, label, labelColor }
}

export default function Register() {
  const [searchParams] = useSearchParams()
  const invitationToken = searchParams.get('invitation') || searchParams.get('token') || ''
  const emailParam = searchParams.get('email') || ''

  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [email, setEmail] = useState(emailParam)
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)

  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [canResend, setCanResend] = useState(false)
  const [resendSent, setResendSent] = useState(false)
  const [success, setSuccess] = useState(false)
  const [invitationData, setInvitationData] = useState(null)

  const [fieldErrors, setFieldErrors] = useState({})
  const cardRef = useRef(null)
  const ripple = useRipple()

  useEffect(() => {
    if (!invitationToken) return
    apiClient
      .get('/auth/invitation/validate', { params: { token: invitationToken } })
      .then((res) => {
        if (res.valid) {
          setInvitationData(res)
          if (res.email) setEmail(res.email)
          if (res.name) {
            const parts = res.name.split(' ')
            if (parts.length > 1) {
              setFirstName(parts[0])
              setLastName(parts.slice(1).join(' '))
            } else {
              setFirstName(res.name)
            }
          }
        }
      })
      .catch(() => {
        // Token invalid/expired - user can still register normally
      })
  }, [invitationToken])

  const strength = evaluatePasswordStrength(password)
  const showMatchHint = confirmPassword.length > 0
  const passwordsMatch = password.length > 0 && confirmPassword === password

  const clearFieldError = (field) => {
    setFieldErrors((prev) => {
      if (!prev[field]) return prev
      const next = { ...prev }
      delete next[field]
      return next
    })
  }

  function validateForm() {
    const nextErrors = {}
    if (!firstName.trim()) nextErrors.firstName = 'Enter your first name.'
    if (!lastName.trim()) nextErrors.lastName = 'Enter your last name.'
    if (!isValidEmail(email)) nextErrors.email = 'Enter a valid email address.'
    if (!(strength.hasLen && strength.hasCase && strength.hasNum)) {
      nextErrors.password = 'Use 8+ characters with upper & lowercase letters and a number.'
    }
    if (!confirmPassword || confirmPassword !== password) {
      nextErrors.confirmPassword = 'Passwords don\u2019t match.'
    }
    setFieldErrors(nextErrors)
    return Object.keys(nextErrors).length === 0
  }

  async function handleSubmit(e) {
    e.preventDefault()
    setError('')
    setCanResend(false)
    setResendSent(false)

    if (!validateForm()) {
      triggerCardShake(cardRef)
      return
    }

    setLoading(true)
    try {
      await register({
        email: email.trim(),
        password,
        first_name: firstName.trim(),
        last_name: lastName.trim(),
      })
      setSuccess(true)
    } catch (err) {
      const data = err?.response?.data
      setError(data?.error || 'Registration failed. Please try again.')
      setCanResend(Boolean(data?.resend))
      triggerCardShake(cardRef)
    } finally {
      setLoading(false)
    }
  }

  async function handleResendVerification() {
    if (!email.trim()) return
    setLoading(true)
    try {
      await resendVerification(email.trim())
      setError('')
      setCanResend(false)
      setResendSent(true)
    } catch {
      setError('Unable to resend verification email. Please try again.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <AuthSplitLayout
      heroLede="Join a community of 48,000+ researchers who submit, review, and publish world-class journals with Asgard International Research Publication."
      cardRef={cardRef}
    >
      {success ? (
        <div className="lp-success-view lp-rise" style={{ '--d': '0.1s' }}>
          <div className="lp-success-ico" aria-hidden="true">
            <CheckIcon size={28} strokeWidth={2.5} />
          </div>
          <h2 className="lp-card-h2">Welcome to Asgard, {firstName.trim()}!</h2>
          <p className="lp-card-sub" style={{ marginBottom: '24px' }}>
            Registration successful. We&rsquo;ve sent a verification link to <strong>{email.trim()}</strong>. Click the link in the email to verify your account, then sign in to continue.
          </p>
          <Link to="/login" className="lp-btn-primary lp-ripple" onClick={ripple} style={{ textDecoration: 'none' }}>
            <span className="lp-btn-label">Sign in now</span>
            <ArrowIcon />
          </Link>
        </div>
      ) : (
        <>
          <h2 className="lp-card-h2 lp-rise" style={{ '--d': '0.12s' }}>Create your account</h2>
          <p className="lp-card-sub lp-rise" style={{ '--d': '0.18s' }}>
            {invitationData ? (
              <>Welcome to the IJIDCR Editorial Board! Set up your password to activate your <strong>Reviewer</strong> account.</>
            ) : (
              'Join Asgard International Research Publication to submit and track your manuscripts.'
            )}
          </p>

          {invitationData && (
            <div className="lp-invite-banner">
              <strong>Editorial Appointment Invitation:</strong> You are registering as{' '}
              <strong>{invitationData.preferred_role || 'Reviewer'}</strong> ({invitationData.section || 'General Section'}). Once verified, your account will have Reviewer privileges.
            </div>
          )}

          {error && (
            <div className="lp-alert lp-alert--error" role="alert">
              {error}
              {canResend && (
                <button type="button" className="lp-alert-action" onClick={handleResendVerification} disabled={loading}>
                  {resendSent ? 'Verification email sent. Check your inbox.' : 'Resend verification email'}
                </button>
              )}
            </div>
          )}

          {resendSent && !error && (
            <div className="lp-alert" style={{ background: '#ecfdf5', color: '#065f46', border: '1px solid rgba(4,120,87,0.3)' }}>
              Verification email sent to <strong>{email.trim()}</strong>. Please check your inbox.
            </div>
          )}

          <a
            href={GOOGLE_AUTH_URL}
            className="lp-btn-google lp-ripple lp-rise"
            style={{ '--d': '0.24s' }}
            onClick={ripple}
          >
            <GoogleIcon />
            Sign up with Google
          </a>

          <div className="lp-divider lp-rise" style={{ '--d': '0.30s' }}>
            <span>or sign up with email</span>
          </div>

          <form onSubmit={handleSubmit} noValidate>
            <div className="lp-grid-2">
              <div className={`lp-field lp-rise${fieldErrors.firstName ? ' lp-field--invalid' : ''}`} style={{ '--d': '0.34s' }}>
                <span className="lp-field-icon"><UserIcon /></span>
                <input
                  id="reg-first-name"
                  type="text"
                  placeholder=" "
                  value={firstName}
                  onChange={(e) => { setFirstName(e.target.value); clearFieldError('firstName') }}
                  autoComplete="given-name"
                />
                <label htmlFor="reg-first-name">First name</label>
                {fieldErrors.firstName && <small className="lp-err">{fieldErrors.firstName}</small>}
              </div>

              <div className={`lp-field lp-rise${fieldErrors.lastName ? ' lp-field--invalid' : ''}`} style={{ '--d': '0.36s' }}>
                <span className="lp-field-icon"><UserIcon /></span>
                <input
                  id="reg-last-name"
                  type="text"
                  placeholder=" "
                  value={lastName}
                  onChange={(e) => { setLastName(e.target.value); clearFieldError('lastName') }}
                  autoComplete="family-name"
                />
                <label htmlFor="reg-last-name">Last name</label>
                {fieldErrors.lastName && <small className="lp-err">{fieldErrors.lastName}</small>}
              </div>
            </div>

            <div className={`lp-field lp-rise${fieldErrors.email ? ' lp-field--invalid' : ''}`} style={{ '--d': '0.40s' }}>
              <span className="lp-field-icon"><EmailIcon /></span>
              <input
                id="reg-email"
                type="email"
                placeholder=" "
                value={email}
                onChange={(e) => { setEmail(e.target.value); clearFieldError('email') }}
                autoComplete="email"
              />
              <label htmlFor="reg-email">Email address</label>
              {fieldErrors.email && <small className="lp-err">{fieldErrors.email}</small>}
            </div>

            <div className={`lp-field lp-field--tail lp-rise${fieldErrors.password ? ' lp-field--invalid' : ''}`} style={{ '--d': '0.44s' }}>
              <span className="lp-field-icon"><LockIcon /></span>
              <input
                id="reg-password"
                type={showPassword ? 'text' : 'password'}
                placeholder=" "
                value={password}
                onChange={(e) => { setPassword(e.target.value); clearFieldError('password') }}
                autoComplete="new-password"
              />
              <label htmlFor="reg-password">Password</label>
              <button
                type="button"
                className={`lp-eye${showPassword ? ' lp-eye--showing' : ''}`}
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? <EyeOffIcon /> : <EyeIcon />}
              </button>
              {fieldErrors.password && <small className="lp-err">{fieldErrors.password}</small>}

              <div className="lp-meter">
                <div className="lp-meter-track">
                  <div
                    className={`lp-meter-fill${strength.score === 2 ? ' lp-meter-fill--s2' : strength.score >= 3 ? ' lp-meter-fill--s3' : ''}`}
                    style={{ width: `${(strength.score / 3) * 100}%` }}
                  />
                </div>
                <p className="lp-meter-label" style={strength.labelColor ? { color: strength.labelColor } : undefined}>
                  {strength.label}
                </p>
              </div>

              <div className="lp-req-row" aria-hidden="true">
                <span className={`lp-chip${strength.hasLen ? ' lp-chip--met' : ''}`}>
                  <CheckIcon size={11} strokeWidth={2.4} /> 8+ characters
                </span>
                <span className={`lp-chip${strength.hasCase ? ' lp-chip--met' : ''}`}>
                  <CheckIcon size={11} strokeWidth={2.4} /> UPPER &amp; lower
                </span>
                <span className={`lp-chip${strength.hasNum ? ' lp-chip--met' : ''}`}>
                  <CheckIcon size={11} strokeWidth={2.4} /> A number
                </span>
              </div>
            </div>

            <div className={`lp-field lp-field--tail lp-rise${fieldErrors.confirmPassword ? ' lp-field--invalid' : ''}`} style={{ '--d': '0.48s' }}>
              <span className="lp-field-icon"><ShieldCheckIcon /></span>
              <input
                id="reg-confirm"
                type={showConfirmPassword ? 'text' : 'password'}
                placeholder=" "
                value={confirmPassword}
                onChange={(e) => { setConfirmPassword(e.target.value); clearFieldError('confirmPassword') }}
                autoComplete="new-password"
              />
              <label htmlFor="reg-confirm">Confirm password</label>
              <button
                type="button"
                className={`lp-eye${showConfirmPassword ? ' lp-eye--showing' : ''}`}
                onClick={() => setShowConfirmPassword((v) => !v)}
                aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
              >
                {showConfirmPassword ? <EyeOffIcon /> : <EyeIcon />}
              </button>
              {fieldErrors.confirmPassword && <small className="lp-err">{fieldErrors.confirmPassword}</small>}
              {showMatchHint && !fieldErrors.confirmPassword && (
                <p className={`lp-match ${passwordsMatch ? 'lp-match--ok' : 'lp-match--bad'}`}>
                  <CheckIcon size={13} strokeWidth={2.4} />
                  <span>{passwordsMatch ? 'Passwords match' : 'Passwords don\u2019t match yet'}</span>
                </p>
              )}
            </div>

            <button
              type="submit"
              className={`lp-btn-primary lp-ripple lp-rise${loading ? ' lp-btn-primary--loading' : ''}`}
              style={{ '--d': '0.54s', marginTop: '22px' }}
              disabled={loading}
              onClick={ripple}
            >
              <span className="lp-spinner" aria-hidden="true" />
              <span className="lp-btn-label">{loading ? 'Creating account…' : 'Create Account'}</span>
              {!loading && <ArrowIcon />}
            </button>
          </form>

          <p className="lp-switch lp-rise" style={{ '--d': '0.58s' }}>
            Already have an account? <Link to="/login" className="lp-link">Sign in</Link>
          </p>
          <p className="lp-terms lp-rise" style={{ '--d': '0.64s' }}>
            By creating an account, you agree to our{' '}
            <Link to="/terms">Terms of Service</Link> and <Link to="/privacy">Privacy Policy</Link>.
          </p>
        </>
      )}
    </AuthSplitLayout>
  )
}
