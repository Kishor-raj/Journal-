import { useEffect, useRef, useCallback } from 'react'

export const GOOGLE_AUTH_URL = `${import.meta.env.VITE_API_BASE_URL || '/api'}/auth/google`

/* ─── Shared SVG Icons ─── */
export function EmailIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2.5" y="4.5" width="19" height="15" rx="3" />
      <path d="m3.5 7 8.5 6 8.5-6" />
    </svg>
  )
}

export function UserIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="8" r="3.6" />
      <path d="M5.5 19.2c1.3-3.1 3.6-4.7 6.5-4.7s5.2 1.6 6.5 4.7" />
    </svg>
  )
}

export function LockIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="4.5" y="10.5" width="15" height="10" rx="2.5" />
      <path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" />
    </svg>
  )
}

export function ShieldCheckIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3.5 19 6v5.2c0 4.6-3 7.6-7 9.3-4-1.7-7-4.7-7-9.3V6z" />
      <path d="M9 12l2.2 2.2L15.5 10" />
    </svg>
  )
}

export function EyeIcon() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  )
}

export function EyeOffIcon() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12Z" />
      <circle cx="12" cy="12" r="3" />
      <path d="m4 4 16 16" />
    </svg>
  )
}

export function GoogleIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.3 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8 3l5.7-5.7C34.5 6.1 29.5 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.2-.1-2.3-.4-3.5z" />
      <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.9 1.2 8 3l5.7-5.7C34.5 6.1 29.5 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 10-2 13.6-5.2l-6.3-5.3C29.2 35.1 26.7 36 24 36c-5.3 0-9.7-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.3-2.3 4.3-4.2 5.7l6.3 5.3C36.9 40.2 44 35 44 24c0-1.2-.1-2.3-.4-3.5z" />
    </svg>
  )
}

export function ArrowIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 12h14M13 6l6 6-6 6" />
    </svg>
  )
}

export function CheckIcon({ size = 18, strokeWidth = 2.6 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20 6 9 17l-5-5" />
    </svg>
  )
}

export function CapsIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 8v4.5M12 15.8h.01" />
    </svg>
  )
}

export function CrestMark() {
  return (
    <svg viewBox="0 0 48 48" fill="none" aria-hidden="true">
      <circle cx="24" cy="24" r="21" stroke="currentColor" strokeWidth="1.6" />
      <path d="M24 19.2c-2.2-1.6-5.6-1.9-8.4-.9v11.4c2.8-1 6.2-.7 8.4.9 2.2-1.6 5.6-1.9 8.4-.9V18.3c-2.8-1-6.2-.7-8.4.9Z"
        stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
      <path d="M24 19.2v11.4" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  )
}

/* ─── Particle background (left hero) ─── */
function Particles() {
  const wrapRef = useRef(null)

  useEffect(() => {
    const wrap = wrapRef.current
    if (!wrap) return
    wrap.innerHTML = ''
    for (let i = 0; i < 22; i++) {
      const p = document.createElement('span')
      const size = 3 + Math.random() * 6
      p.className = 'lp-particle' + (Math.random() > 0.72 ? ' lp-particle--ring' : '')
      p.style.cssText = `
        left:${Math.random() * 100}%;
        width:${size}px; height:${size}px;
        --sway:${(Math.random() * 140 - 70).toFixed(0)}px;
        --o:${(0.2 + Math.random() * 0.5).toFixed(2)};
        animation-duration:${(9 + Math.random() * 14).toFixed(1)}s;
        animation-delay:${(-Math.random() * 20).toFixed(1)}s;
      `
      wrap.appendChild(p)
    }
  }, [])

  return <div ref={wrapRef} className="lp-particles" aria-hidden="true" />
}

/* ─── Ripple effect helper ─── */
export function useRipple() {
  return useCallback((e) => {
    const btn = e.currentTarget
    const r = btn.getBoundingClientRect()
    const d = Math.max(r.width, r.height) * 2
    const span = document.createElement('span')
    span.className = 'lp-ripple-ink'
    span.style.cssText = `width:${d}px;height:${d}px;left:${e.clientX - r.left - d / 2}px;top:${e.clientY - r.top - d / 2}px`
    btn.appendChild(span)
    span.addEventListener('animationend', () => span.remove())
  }, [])
}

/* ─── Shared Left Hero Panel with Floating Book Artwork ─── */
function AuthHeroPanel({ lede }) {
  return (
    <section className="lp-hero" aria-hidden="true">
      <Particles />

      <div className="lp-hero-inner">
        <div className="lp-brand lp-rise" style={{ '--d': '0.05s' }}>
          <svg viewBox="0 0 48 48" fill="none" aria-hidden="true">
            <circle cx="24" cy="24" r="21" stroke="currentColor" strokeWidth="1.6" opacity=".9" />
            <circle cx="24" cy="24" r="17.5" stroke="currentColor" strokeWidth=".8" opacity=".45" />
            <path d="M24 19.2c-2.2-1.6-5.6-1.9-8.4-.9v11.4c2.8-1 6.2-.7 8.4.9 2.2-1.6 5.6-1.9 8.4-.9V18.3c-2.8-1-6.2-.7-8.4.9Z"
              stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
            <path d="M24 19.2v11.4" stroke="currentColor" strokeWidth="1.2" />
            <path d="m24 8.6 1 2.1 2.3.3-1.7 1.6.4 2.3-2-1.2-2 1.2.4-2.3-1.7-1.6 2.3-.3Z" fill="currentColor" />
          </svg>
          <div>
            <strong>Asgard</strong>
            <span>International Research Publication</span>
          </div>
        </div>

        <h1 className="lp-hero-h1 lp-rise" style={{ '--d': '0.15s' }}>
          Where research<br /><em>takes flight.</em>
        </h1>

        <p className="lp-lede lp-rise" style={{ '--d': '0.25s' }}>
          {lede}
        </p>

        {/* Floating book illustration reused across auth pages */}
        <div className="lp-art lp-rise" style={{ '--d': '0.35s' }}>
          <svg viewBox="0 0 520 400" fill="none" aria-hidden="true">
            <defs>
              <linearGradient id="lpPageL" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0" stopColor="#fdfaf2" /><stop offset="1" stopColor="#efe6cf" />
              </linearGradient>
              <linearGradient id="lpPageR" x1="1" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="#fdfaf2" /><stop offset="1" stopColor="#efe6cf" />
              </linearGradient>
              <radialGradient id="lpGlow" cx=".5" cy=".5" r=".5">
                <stop offset="0" stopColor="#e9c04a" stopOpacity=".26" />
                <stop offset="1" stopColor="#e9c04a" stopOpacity="0" />
              </radialGradient>
            </defs>
            <circle cx="260" cy="215" r="185" fill="url(#lpGlow)" />
            <ellipse cx="260" cy="332" rx="150" ry="15" fill="#0b1526" opacity=".55" />
            <g className="lp-float">
              <path d="M84 238c50-22 128-26 176 2 48-28 126-24 176 2v14c-50-26-128-30-176-2-48-28-126-24-176 2Z" fill="#8a6a14" />
              <path d="M88 232c50-22 128-26 176 2 48-28 126-24 176 2v16c-50-26-128-30-176-2-48-28-126-24-176 2Z" fill="#c9a227" />
              <path d="M260 240c-44-26-116-28-166-6v58c50-22 122-20 166 6Z" fill="url(#lpPageL)" />
              <path d="M260 240c44-26 116-28 166-6v58c-50-22-122-20-166 6Z" fill="url(#lpPageR)" />
              <path d="M260 240c-3 2-3 58 0 58s3-56 0-58Z" fill="#d9cba4" />
              <g stroke="#c9a227" strokeWidth="4" strokeLinecap="round" opacity=".85">
                <path d="M118 250c26-8 54-9 76-2" />
                <path d="M118 268c26-8 54-9 76-2" />
                <path d="M118 286c20-6 42-7 60-2" opacity=".55" />
              </g>
              <g stroke="#b9c2d8" strokeWidth="4" strokeLinecap="round" opacity=".8">
                <path d="M326 248c22-7 50-6 76 2" />
                <path d="M326 266c22-7 50-6 76 2" />
                <path d="M326 284c18-6 38-5 56 1" opacity=".55" />
              </g>
              <path d="M256 298l-8 34 9-6 8 6 2-34Z" fill="#c9a227" />
            </g>
            <g className="lp-float lp-float--2">
              <g transform="translate(392 92) rotate(18)">
                <path d="M0 46C6 22 22 4 44 0c-2 22-14 40-34 48Z" fill="#f6efe0" />
                <path d="M0 46C6 22 22 4 44 0" stroke="#c9a227" strokeWidth="2.5" strokeLinecap="round" />
                <path d="M4 44 22 26" stroke="#c9a227" strokeWidth="1.6" opacity=".7" />
                <path d="M-8 56l8-10 4 4Z" fill="#c9a227" />
              </g>
            </g>
            <g className="lp-float lp-float--3">
              <g transform="translate(96 104) rotate(-10)">
                <rect width="52" height="66" rx="6" fill="#f6efe0" />
                <g stroke="#c9a227" strokeWidth="3.4" strokeLinecap="round">
                  <path d="M11 16h30M11 28h30M11 40h20" />
                </g>
              </g>
            </g>
            <g className="lp-float lp-float--2">
              <g transform="translate(430 188) rotate(8)">
                <rect width="44" height="56" rx="6" fill="#f6efe0" />
                <g stroke="#b9c2d8" strokeWidth="3.2" strokeLinecap="round">
                  <path d="M9 14h26M9 25h26M9 36h16" />
                </g>
              </g>
            </g>
            <g fill="#e9c04a">
              <path className="lp-twinkle" d="M204 64l4.5 12 12 4.5-12 4.5-4.5 12-4.5-12-12-4.5 12-4.5Z" />
              <path className="lp-twinkle lp-twinkle--2" d="M336 44l3.6 9.6 9.6 3.6-9.6 3.6-3.6 9.6-3.6-9.6-9.6-3.6 9.6-3.6Z" />
              <path className="lp-twinkle lp-twinkle--3" d="M468 84l3 8 8 3-8 3-3 8-3-8-8-3 8-3Z" />
            </g>
            <g stroke="#e9c04a" opacity=".65">
              <circle className="lp-float lp-float--3" cx="76" cy="196" r="7" />
              <circle className="lp-float" cx="470" cy="252" r="5" />
              <circle className="lp-float lp-float--2" cx="140" cy="46" r="4" />
            </g>
          </svg>
        </div>

        <ul className="lp-stats lp-rise" style={{ '--d': '0.45s' }}>
          <li><b>120+</b><span>Journals</span></li>
          <li><b>48k</b><span>Researchers</span></li>
          <li><b>190</b><span>Countries</span></li>
        </ul>

        <p className="lp-quote lp-rise" style={{ '--d': '0.55s' }}>
          "Quality is never an accident — it is always the result of intelligent effort."
        </p>
      </div>
    </section>
  )
}

/* ─── Shared Split Page Wrapper with 3D Card Tilt & Shake Trigger ─── */
export function AuthSplitLayout({
  heroLede = 'Submit, review, and publish world-class journals alongside a community of 48,000+ researchers across the globe.',
  cardRef: externalCardRef,
  children,
}) {
  const internalCardRef = useRef(null)
  const cardRef = externalCardRef || internalCardRef
  const stageRef = useRef(null)

  useEffect(() => {
    const stage = stageRef.current
    const card = cardRef.current
    if (!stage || !card) return
    if (!matchMedia('(pointer:fine)').matches) return

    const onMove = (e) => {
      const r = stage.getBoundingClientRect()
      const rx = ((e.clientY - r.top) / r.height - 0.5) * -6
      const ry = ((e.clientX - r.left) / r.width - 0.5) * 8
      card.style.transform = `rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg)`
    }
    const onLeave = () => {
      card.style.transform = ''
    }

    stage.addEventListener('mousemove', onMove)
    stage.addEventListener('mouseleave', onLeave)
    return () => {
      stage.removeEventListener('mousemove', onMove)
      stage.removeEventListener('mouseleave', onLeave)
    }
  }, [cardRef])

  return (
    <div className="lp-page">
      <AuthHeroPanel lede={heroLede} />

      <section className="lp-auth">
        <span className="lp-deco lp-deco--ring1" aria-hidden="true" />
        <span className="lp-deco lp-deco--ring2" aria-hidden="true" />

        <div className="lp-stage" ref={stageRef}>
          <div className="lp-card" ref={cardRef}>
            <div className="lp-crest lp-rise" style={{ '--d': '0.05s' }}>
              <CrestMark />
              <span>Asgard International Research Publication</span>
            </div>
            {children}
          </div>
        </div>
      </section>
    </div>
  )
}

export function triggerCardShake(cardRef) {
  const card = cardRef?.current
  if (!card) return
  card.classList.remove('lp-card--shake')
  void card.offsetWidth
  card.classList.add('lp-card--shake')
}
