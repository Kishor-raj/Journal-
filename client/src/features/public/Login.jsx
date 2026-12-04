import { useState, useEffect, useRef } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { login, resendVerification } from '../../services/authService'
import { setStoredToken } from '../../services/apiClient'
import { useAuth } from '../../context/AuthContext'
import {
  AuthSplitLayout,
  triggerCardShake,
  useRipple,
  EmailIcon,
  LockIcon,
  EyeIcon,
  EyeOffIcon,
  GoogleIcon,
  ArrowIcon,
  CheckIcon,
  CapsIcon,
  GOOGLE_AUTH_URL,
} from '../auth/AuthSplitShell'

/* ─── helper: validate returnTo to prevent open-redirect ─── */
function safeReturnTo(value) {
  if (!value) return null
  const candidate = String(value)
  if (!candidate.startsWith('/')) return null
  if (candidate.startsWith('//')) return null
  if (/^\/[^/]*:/.test(candidate) || candidate.includes('://')) return null
  return candidate
}

/* ─── Main Login Component ─── */
export default function Login() {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const { refetchUser } = useAuth()

  const returnTo = safeReturnTo(searchParams.get('returnTo'))

  /* form state */
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [remember, setRemember] = useState(false)
  const [loading, setLoading] = useState(false)
  const [success, setSuccess] = useState(false)
  const [error, setError] = useState('')
  const [errorCode, setErrorCode] = useState('')
  const [resendSent, setResendSent] = useState(false)
  const [capsOn, setCapsOn] = useState(false)

  /* field-level validation */
  const [emailErr, setEmailErr] = useState('')
  const [passErr, setPassErr] = useState('')

  const cardRef = useRef(null)
  const urlError = searchParams.get('error')

  /* prefill remembered email */
  useEffect(() => {
    const saved = localStorage.getItem('asgard_email')
    if (saved) {
      setEmail(saved)
      setRemember(true)
    }
  }, [])

  /* submit */
  async function handleSubmit(e) {
    e.preventDefault()
    setError('')
    setErrorCode('')
    setResendSent(false)

    let ok = true
    const em = email.trim()

    if (!em) { setEmailErr('Email is required.'); ok = false }
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) { setEmailErr('Enter a valid email address.'); ok = false }
    else { setEmailErr('') }

    if (!password) { setPassErr('Password is required.'); ok = false }
    else if (password.length < 6) { setPassErr('Password must be at least 6 characters.'); ok = false }
    else { setPassErr('') }

    if (!ok) { triggerCardShake(cardRef); return }

    /* remember-me */
    if (remember) localStorage.setItem('asgard_email', em)
    else localStorage.removeItem('asgard_email')

    setLoading(true)
    try {
      const data = await login({ email: em, password })
      setStoredToken(data.token)
      setSuccess(true)
      const userData = await refetchUser()
      setTimeout(() => {
        if (returnTo) {
          navigate(returnTo, { replace: true })
        } else if (userData) {
          navigate('/dashboard', { replace: true })
        } else {
          navigate('/', { replace: true })
        }
      }, 900)
    } catch (err) {
      const code = err?.response?.data?.code
      const message = err?.response?.data?.error || 'Login failed. Please try again.'
      setError(message)
      setErrorCode(code || '')
      triggerCardShake(cardRef)
    } finally {
      setLoading(false)
    }
  }

  /* resend verification */
  async function handleResend() {
    setResendSent(false)
    if (!email.trim()) { setError('Enter your email to resend the verification link.'); return }
    setLoading(true)
    try {
      await resendVerification(email)
      setError('')
      setResendSent(true)
    } catch {
      setError('Unable to resend verification email. Please try again.')
    } finally {
      setLoading(false)
    }
  }

  const ripple = useRipple()

  return (
    <AuthSplitLayout cardRef={cardRef}>
      <h2 className="lp-card-h2 lp-rise" style={{ '--d': '0.12s' }}>Welcome back</h2>
      <p className="lp-card-sub lp-rise" style={{ '--d': '0.18s' }}>
        Sign in to continue to your editorial dashboard.
      </p>

      {/* Error alert */}
      {(urlError || error) && (
        <div className="lp-alert lp-alert--error" role="alert">
          {urlError === 'auth_failed' ? 'Authentication failed. Please try again.' : error}
          {errorCode === 'EMAIL_NOT_VERIFIED' && (
            <button type="button" className="lp-alert-action" onClick={handleResend} disabled={loading}>
              {resendSent ? 'Verification email sent. Check your inbox.' : 'Resend verification email'}
            </button>
          )}
        </div>
      )}

      {/* Google button */}
      <a
        href={GOOGLE_AUTH_URL}
        className="lp-btn-google lp-ripple lp-rise"
        style={{ '--d': '0.24s' }}
        onClick={ripple}
      >
        <GoogleIcon />
        Continue with Google
      </a>

      <div className="lp-divider lp-rise" style={{ '--d': '0.30s' }}>
        <span>or sign in with email</span>
      </div>

      <form onSubmit={handleSubmit} noValidate>

        {/* Email field */}
        <div className={`lp-field lp-rise${emailErr ? ' lp-field--invalid' : ''}`} style={{ '--d': '0.34s' }}>
          <span className="lp-field-icon"><EmailIcon /></span>
          <input
            type="email"
            id="lp-email"
            placeholder=" "
            value={email}
            onChange={(e) => { setEmail(e.target.value); setEmailErr('') }}
            autoComplete="email"
          />
          <label htmlFor="lp-email">Email address</label>
          {emailErr && <small className="lp-err">{emailErr}</small>}
        </div>

        {/* Password field */}
        <div className={`lp-field lp-rise${passErr ? ' lp-field--invalid' : ''}`} style={{ '--d': '0.40s' }}>
          <span className="lp-field-icon"><LockIcon /></span>
          <input
            type={showPassword ? 'text' : 'password'}
            id="lp-password"
            placeholder=" "
            value={password}
            onChange={(e) => { setPassword(e.target.value); setPassErr('') }}
            autoComplete="current-password"
            onKeyDown={(e) => { if (e.getModifierState) setCapsOn(e.getModifierState('CapsLock')) }}
            onKeyUp={(e) => { if (e.getModifierState) setCapsOn(e.getModifierState('CapsLock')) }}
            onBlur={() => setCapsOn(false)}
          />
          <label htmlFor="lp-password">Password</label>
          <button
            type="button"
            className={`lp-eye${showPassword ? ' lp-eye--showing' : ''}`}
            onClick={() => setShowPassword((v) => !v)}
            aria-label={showPassword ? 'Hide password' : 'Show password'}
          >
            {showPassword ? <EyeOffIcon /> : <EyeIcon />}
          </button>
          {passErr && <small className="lp-err">{passErr}</small>}
        </div>

        {/* Caps-lock hint */}
        {capsOn && (
          <p className="lp-caps-hint">
            <CapsIcon /> Caps Lock is on
          </p>
        )}

        {/* Remember / Forgot row */}
        <div className="lp-row lp-rise" style={{ '--d': '0.46s' }}>
          <label className="lp-check">
            <input
              type="checkbox"
              checked={remember}
              onChange={(e) => setRemember(e.target.checked)}
            />
            <span className="lp-check-box">
              <CheckIcon size={11} strokeWidth={3.4} />
            </span>
            Remember me
          </label>
          <Link to="/forgot-password" className="lp-link">Forgot password?</Link>
        </div>

        {/* Submit button */}
        <button
          type="submit"
          className={`lp-btn-primary lp-ripple lp-rise${loading ? ' lp-btn-primary--loading' : ''}${success ? ' lp-btn-primary--success' : ''}`}
          style={{ '--d': '0.52s' }}
          disabled={loading || success}
          onClick={ripple}
        >
          <span className="lp-spinner" aria-hidden="true" />
          <span className="lp-btn-label">
            {success ? 'Signed in!' : loading ? 'Signing in…' : 'Sign In'}
          </span>
          {!loading && !success && <ArrowIcon />}
          {success && <CheckIcon />}
        </button>
      </form>

      <p className="lp-switch lp-rise" style={{ '--d': '0.58s' }}>
        New to Asgard?{' '}
        <Link to="/register" className="lp-link">Create an account</Link>
      </p>
      <p className="lp-terms lp-rise" style={{ '--d': '0.64s' }}>
        By signing in, you agree to our{' '}
        <Link to="/terms">Terms of Service</Link> and <Link to="/privacy">Privacy Policy</Link>.
      </p>
    </AuthSplitLayout>
  )
}
