import { useState, useEffect, useCallback } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext'
import FormField from '../../shared/components/FormField'
import Button from '../../shared/components/Button'
import FileUpload from '../../shared/components/FileUpload'
import { isValidEmail } from '../../utils/validation'
import {
  createDraft,
  getManuscript,
  updateManuscript,
  addAuthor,
  updateAuthor,
  removeAuthor,
  submitManuscript,
  requestSignature,
  confirmUpload,
  deleteManuscriptFile,
  getCategories,
  getArticleTypes,
} from './services/manuscriptService'

const STEPS = [
  { key: 'basic', label: 'Basic Information' },
  { key: 'authors', label: 'Authors' },
  { key: 'files', label: 'Manuscript Files' },
  { key: 'metadata', label: 'Metadata & Declarations' },
  { key: 'review', label: 'Review' },
  { key: 'submit', label: 'Submit' },
]



const CONTRIBUTION_ROLES = [
  'Conceptualization',
  'Data Curation',
  'Formal Analysis',
  'Investigation',
  'Methodology',
  'Project Administration',
  'Resources',
  'Software',
  'Supervision',
  'Validation',
  'Visualization',
  'Writing – Original Draft',
  'Writing – Review & Editing',
]

// Enhanced styles matching the author.html design
const styles = {
  page: {
    fontFamily: "'DM Sans', sans-serif",
    maxWidth: '100%',
  },
  
  // Wizard progress bar
  wizardProgress: {
    display: 'flex',
    alignItems: 'center',
    gap: '0',
    marginBottom: '32px',
    position: 'relative',
  },
  wizardStep: {
    flex: 1,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: '6px',
    position: 'relative',
    zIndex: 1,
  },
  wizardNum: (isActive, isCompleted) => ({
    width: '36px',
    height: '36px',
    borderRadius: '50%',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    fontSize: '13px',
    fontWeight: 700,
    border: `2px solid ${isCompleted ? 'var(--color-success)' : isActive ? 'var(--color-info, #2E6B9E)' : 'var(--color-rule-grey)'}`,
    background: isCompleted ? 'var(--color-success)' : isActive ? 'var(--color-info, #2E6B9E)' : 'var(--color-surface)',
    color: isCompleted || isActive ? 'white' : 'var(--color-text-muted)',
    boxShadow: isActive ? '0 0 0 4px rgba(46, 107, 158, 0.15)' : 'none',
    transition: 'all 0.15s ease',
  }),
  wizardStepLabel: (isActive, isCompleted) => ({
    fontSize: '11px',
    fontWeight: 600,
    color: isCompleted ? 'var(--color-success)' : isActive ? 'var(--color-info, #2E6B9E)' : 'var(--color-text-muted)',
    textAlign: 'center',
  }),
  wizardLine: (isCompleted) => ({
    position: 'absolute',
    top: '18px',
    left: 'calc(50% + 18px)',
    right: 'calc(-50% + 18px)',
    height: '2px',
    background: isCompleted ? 'var(--color-success)' : 'var(--color-rule-grey)',
    zIndex: 0,
    transition: 'background 0.2s ease',
  }),
  
  // Card styling
  card: {
    background: 'var(--color-surface)',
    border: '1px solid var(--color-rule-grey)',
    borderRadius: '12px',
    overflow: 'hidden',
  },
  cardBody: {
    padding: '24px',
    minHeight: '400px',
  },
  
  // Typography
  sectionTitle: {
    fontSize: '18px',
    fontWeight: 700,
    color: 'var(--color-ink-navy)',
    marginBottom: '24px',
  },
  
  // Form inputs
  input: {
    width: '100%',
    padding: '9px 12px',
    fontSize: '14px',
    fontFamily: 'inherit',
    border: '1px solid var(--color-rule-grey)',
    borderRadius: '8px',
    outline: 'none',
    background: 'var(--color-surface)',
    color: 'var(--color-ink-black)',
    transition: 'all 0.15s ease',
  },
  textarea: {
    width: '100%',
    padding: '9px 12px',
    fontSize: '14px',
    fontFamily: 'inherit',
    border: '1px solid var(--color-rule-grey)',
    borderRadius: '8px',
    outline: 'none',
    background: 'var(--color-surface)',
    color: 'var(--color-ink-black)',
    resize: 'vertical',
    minHeight: '100px',
    transition: 'all 0.15s ease',
  },
  select: {
    width: '100%',
    padding: '9px 32px 9px 12px',
    fontSize: '14px',
    fontFamily: 'inherit',
    border: '1px solid var(--color-rule-grey)',
    borderRadius: '8px',
    outline: 'none',
    background: 'var(--color-surface)',
    color: 'var(--color-ink-black)',
    cursor: 'pointer',
    appearance: 'none',
    backgroundImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Cpath fill='%238B8F9A' d='M3 4.5l3 3 3-3'/%3E%3C/svg%3E")`,
    backgroundRepeat: 'no-repeat',
    backgroundPosition: 'right 10px center',
    transition: 'all 0.15s ease',
  },
  formRow: {
    display: 'grid',
    gridTemplateColumns: '1fr 1fr',
    gap: '16px',
  },
  formHint: {
    fontSize: '12px',
    color: 'var(--color-text-muted)',
    marginTop: '4px',
  },
  
  // Alert banners
  alertBanner: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: '12px',
    padding: '12px 16px',
    borderRadius: '8px',
    fontSize: '13px',
    marginBottom: '16px',
  },
  alertInfo: {
    background: 'rgba(46, 107, 158, 0.08)',
    border: '1px solid rgba(46, 107, 158, 0.3)',
    color: '#1A4A6E',
  },
  alertWarning: {
    background: 'rgba(196, 139, 30, 0.08)',
    border: '1px solid rgba(196, 139, 30, 0.3)',
    color: '#7A5A10',
  },
  alertDanger: {
    background: 'rgba(184, 51, 51, 0.08)',
    border: '1px solid rgba(184, 51, 51, 0.3)',
    color: '#7A1A1A',
  },
  alertSuccess: {
    background: 'rgba(43, 122, 75, 0.08)',
    border: '1px solid rgba(43, 122, 75, 0.3)',
    color: '#1A5A30',
  },
  
  // Upload zone
  uploadZone: {
    border: '2px dashed var(--color-rule-grey)',
    borderRadius: '12px',
    padding: '48px',
    textAlign: 'center',
    cursor: 'pointer',
    transition: 'all 0.15s ease',
    background: 'var(--color-surface)',
  },
  uploadZoneHover: {
    borderColor: 'var(--color-info, #2E6B9E)',
    background: 'var(--dash-info-bg)',
  },
  uploadIcon: {
    fontSize: '32px',
    color: 'var(--color-info, #2E6B9E)',
    marginBottom: '12px',
  },
  uploadText: {
    fontSize: '14px',
    fontWeight: 600,
    color: 'var(--color-ink-navy)',
    marginBottom: '4px',
  },
  uploadHint: {
    fontSize: '12px',
    color: 'var(--color-text-muted)',
  },
  
  // File item
  fileItem: {
    display: 'flex',
    alignItems: 'center',
    gap: '12px',
    padding: '12px 16px',
    border: '1px solid var(--color-rule-grey)',
    borderRadius: '8px',
    marginBottom: '8px',
    background: 'var(--color-surface)',
  },
  fileItemIcon: {
    width: '40px',
    height: '40px',
    borderRadius: '6px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    fontSize: '18px',
    flexShrink: 0,
  },
  fileItemInfo: {
    flex: 1,
    minWidth: 0,
  },
  fileItemName: {
    fontSize: '13px',
    fontWeight: 600,
    color: 'var(--color-ink-navy)',
  },
  fileItemMeta: {
    fontSize: '11px',
    color: 'var(--color-text-muted)',
  },
  
  // Author chip
  authorChip: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    padding: '10px 14px',
    border: '1px solid var(--color-rule-grey)',
    borderRadius: '8px',
    marginBottom: '8px',
    background: 'var(--color-surface)',
  },
  authorChipAvatar: {
    width: '32px',
    height: '32px',
    borderRadius: '50%',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    fontSize: '11px',
    fontWeight: 700,
    color: 'white',
    flexShrink: 0,
  },
  authorChipInfo: {
    flex: 1,
    minWidth: 0,
  },
  authorChipName: {
    fontSize: '13px',
    fontWeight: 600,
    color: 'var(--color-ink-navy)',
  },
  authorChipAffil: {
    fontSize: '11px',
    color: 'var(--color-text-muted)',
  },
  
  // Co-author notice
  coauthorNotice: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: '10px',
    padding: '12px 14px',
    background: 'rgba(124, 58, 237, 0.08)',
    border: '1px solid rgba(124, 58, 237, 0.3)',
    borderRadius: '8px',
    fontSize: '13px',
    color: '#5B21B6',
    marginBottom: '16px',
  },
  
  // Navigation buttons
  navButtons: {
    display: 'flex',
    justifyContent: 'space-between',
    marginTop: '16px',
  },
  
  // Checkbox
  checkbox: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: '10px',
    marginBottom: '16px',
    cursor: 'pointer',
  },
  checkboxInput: {
    width: '18px',
    height: '18px',
    marginTop: '2px',
    accentColor: 'var(--color-success)',
    cursor: 'pointer',
    flexShrink: 0,
  },
  checkboxLabel: {
    fontSize: '14px',
    color: 'var(--color-ink-black)',
    lineHeight: 1.5,
    cursor: 'pointer',
  },
  
  // Review section
  reviewSection: {
    padding: '16px',
    background: 'var(--color-vellum, #F9F8F6)',
    borderRadius: '8px',
    marginBottom: '16px',
    fontSize: '13px',
    lineHeight: 1.8,
  },
  reviewLabel: {
    fontSize: '11px',
    fontWeight: 600,
    color: 'var(--color-text-muted)',
    textTransform: 'uppercase',
    letterSpacing: '0.05em',
    marginBottom: '4px',
  },
  
  // Submit section
  submitContainer: {
    textAlign: 'center',
    padding: '32px 20px',
  },
  submitIcon: {
    width: '64px',
    height: '64px',
    borderRadius: '50%',
    background: 'rgba(43, 122, 75, 0.08)',
    color: 'var(--color-success)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    fontSize: '28px',
    margin: '0 auto 24px',
  },
  submitTitle: {
    fontSize: '20px',
    fontWeight: 700,
    marginBottom: '8px',
    color: 'var(--color-ink-navy)',
  },
  submitDesc: {
    fontSize: '14px',
    color: 'var(--color-text-muted)',
    maxWidth: '500px',
    margin: '0 auto 24px',
    lineHeight: 1.7,
  },
  
  // Keywords
  tagInput: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '6px',
    padding: '8px 12px',
    minHeight: '40px',
    alignItems: 'center',
    border: '1px solid var(--color-rule-grey)',
    borderRadius: '8px',
    background: 'var(--color-surface)',
  },
  tag: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    background: 'var(--color-citation-gold)',
    color: 'var(--color-ink-navy)',
    borderRadius: '9999px',
    padding: '3px 10px',
    fontSize: '13px',
    fontWeight: 500,
  },
  tagRemove: {
    background: 'none',
    border: 'none',
    color: 'var(--color-ink-navy)',
    cursor: 'pointer',
    padding: 0,
    marginLeft: '2px',
    fontSize: '14px',
    fontWeight: 700,
  },
  tagInputField: {
    border: 'none',
    outline: 'none',
    fontSize: '14px',
    flex: 1,
    minWidth: '120px',
    background: 'transparent',
    color: 'var(--color-ink-black)',
  },
}

// Keyword Input Component
function KeywordInput({ value = [], onChange, error }) {
  const [inputValue, setInputValue] = useState('')
  const keywordsList = Array.isArray(value)
    ? value
    : typeof value === 'string' && value.trim()
    ? value.split(',').map((s) => s.trim()).filter(Boolean)
    : []

  const addKeywords = (keywordsToAdd) => {
    const cleaned = keywordsToAdd
      .map((k) => k.trim())
      .filter((k) => k.length > 0 && !keywordsList.some((existing) => existing.toLowerCase() === k.toLowerCase()))
    if (cleaned.length > 0) {
      onChange([...keywordsList, ...cleaned])
    }
  }

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault()
      if (inputValue.trim()) {
        addKeywords(inputValue.split(','))
        setInputValue('')
      }
    } else if (e.key === 'Backspace' && !inputValue && keywordsList.length > 0) {
      onChange(keywordsList.slice(0, -1))
    }
  }

  const handleInputChange = (e) => {
    const val = e.target.value
    if (val.includes(',')) {
      addKeywords(val.split(','))
      setInputValue('')
    } else {
      setInputValue(val)
    }
  }

  const handleBlur = () => {
    if (inputValue.trim()) {
      addKeywords(inputValue.split(','))
      setInputValue('')
    }
  }

  const removeKeyword = (idx) => {
    onChange(keywordsList.filter((_, i) => i !== idx))
  }

  return (
    <FormField label="Keywords" required error={error} helperText="Enter 3-6 keywords separated by commas or Enter">
      <div style={styles.tagInput}>
        {keywordsList.map((kw, i) => (
          <span key={i} style={styles.tag}>
            {kw}
            <button
              style={styles.tagRemove}
              onClick={() => removeKeyword(i)}
              type="button"
              aria-label={`Remove ${kw}`}
            >
              ×
            </button>
          </span>
        ))}
        <input
          type="text"
          value={inputValue}
          onChange={handleInputChange}
          onKeyDown={handleKeyDown}
          onBlur={handleBlur}
          placeholder={keywordsList.length === 0 ? 'e.g., machine learning, neural networks, NLP' : 'Add keyword...'}
          style={styles.tagInputField}
        />
      </div>
    </FormField>
  )
}

// Step 1: Basic Information
function StepBasic({ manuscript, onChange, errors }) {
  const [dbCategories, setDbCategories] = useState([])
  const [catLoading, setCatLoading] = useState(true)
  const [catError, setCatError] = useState(false)
  const [dbArticleTypes, setDbArticleTypes] = useState([])
  const [typeLoading, setTypeLoading] = useState(true)
  const [typeError, setTypeError] = useState(false)

  const fetchCategories = () => {
    setCatLoading(true)
    setCatError(false)
    getCategories()
      .then((res) => {
        const data = res?.data ?? res
        setDbCategories(Array.isArray(data) ? data : [])
      })
      .catch(() => {
        setCatError(true)
        setDbCategories([])
      })
      .finally(() => setCatLoading(false))
  }

  const fetchArticleTypes = () => {
    setTypeLoading(true)
    setTypeError(false)
    getArticleTypes()
      .then((res) => {
        const data = res?.data ?? res
        setDbArticleTypes(Array.isArray(data) ? data : [])
      })
      .catch(() => {
        setTypeError(true)
        setDbArticleTypes([])
      })
      .finally(() => setTypeLoading(false))
  }

  useEffect(() => {
    fetchCategories()
    fetchArticleTypes()
  }, [])

  const handleChange = (field, value) => {
    onChange({ ...manuscript, [field]: value })
  }

  const handleCategoryChange = (e) => {
    const selectedId = e.target.value
    const selected = dbCategories.find((c) => c.id === selectedId)
    onChange({
      ...manuscript,
      category_id: selectedId,
      category_name: selected ? selected.name : '',
    })
  }

  return (
    <div>
      <h2 style={styles.sectionTitle}>Basic Information</h2>

      <FormField label="Manuscript Title" required error={errors.title}>
        <input
          type="text"
          value={manuscript.title || ''}
          onChange={(e) => handleChange('title', e.target.value)}
          placeholder="Enter the full title of your manuscript"
          style={styles.input}
        />
      </FormField>

      <FormField label="Abstract" required error={errors.abstract} helperText="Do not include author names or affiliations if the journal uses double-blind review.">
        <textarea
          value={manuscript.abstract || ''}
          onChange={(e) => handleChange('abstract', e.target.value)}
          placeholder="Structured or unstructured abstract (typically 200-300 words)..."
          style={{ ...styles.textarea, minHeight: '120px' }}
        />
      </FormField>

      <div style={styles.formRow}>
        <FormField label="Subject / Category" required error={errors.category_id}>
          <select
            value={manuscript.category_id || ''}
            onChange={handleCategoryChange}
            style={{
              ...styles.select,
              opacity: catLoading ? 0.6 : 1,
            }}
            disabled={catLoading}
          >
            <option value="">
              {catLoading
                ? 'Loading...'
                : catError
                ? 'Failed to load — retry'
                : dbCategories.length === 0
                ? 'No categories available'
                : 'Select subject...'}
            </option>
            {dbCategories.map((cat) => (
              <option key={cat.id} value={cat.id}>{cat.name}</option>
            ))}
          </select>
          {catError && (
            <div style={{ ...styles.formHint, color: 'var(--color-danger)', marginTop: '4px' }}>
              Could not load categories.{' '}
              <span
                style={{ textDecoration: 'underline', cursor: 'pointer' }}
                onClick={fetchCategories}
              >
                Retry
              </span>
            </div>
          )}
        </FormField>

        <FormField label="Article Type" required error={errors.article_type}>
          <select
            value={manuscript.article_type || ''}
            onChange={(e) => handleChange('article_type', e.target.value)}
            style={{ ...styles.select, opacity: typeLoading ? 0.6 : 1 }}
            disabled={typeLoading}
          >
            <option value="">
              {typeLoading
                ? 'Loading...'
                : typeError
                ? 'Failed to load — retry'
                : dbArticleTypes.length === 0
                ? 'No types available'
                : 'Select type...'}
            </option>
            {dbArticleTypes.map((t) => (
              <option key={t.id} value={t.name}>{t.name}</option>
            ))}
          </select>
          {typeError && (
            <div style={{ ...styles.formHint, color: 'var(--color-danger)', marginTop: '4px' }}>
              Could not load article types.{' '}
              <span style={{ textDecoration: 'underline', cursor: 'pointer' }} onClick={fetchArticleTypes}>Retry</span>
            </div>
          )}
        </FormField>
      </div>

      <KeywordInput
        value={manuscript.keywords || []}
        onChange={(kw) => handleChange('keywords', kw)}
        error={errors.keywords}
      />
    </div>
  )
}

const MAX_CO_AUTHORS = 10

function splitManuscriptAuthors(authors = [], user = null) {
  const currentUserId = user?.id || user?.uid
  const currentUserEmail = (user?.email || '').toLowerCase().trim()
  const primaryAuthor =
    authors.find((a) => a.user_id && currentUserId && a.user_id === currentUserId) ||
    (currentUserEmail
      ? authors.find(
          (a) =>
            (a.email || '').toLowerCase().trim() === currentUserEmail ||
            (a.profile_email || '').toLowerCase().trim() === currentUserEmail
        )
      : null) ||
    authors.find((a) => a.author_order === 1) ||
    authors[0]

  const coAuthors = authors.filter((a) => {
    if (!a) return false
    if (primaryAuthor?.id && a.id === primaryAuthor.id) return false
    if (currentUserId && a.user_id === currentUserId) return false
    const authorEmail = (a.email || a.profile_email || '').toLowerCase().trim()
    if (currentUserEmail && authorEmail && authorEmail === currentUserEmail) return false
    return true
  })

  return { primaryAuthor, coAuthors, currentUserEmail }
}

// Step 2: Authors
function StepAuthors({
  manuscript,
  onChange,
  coAuthorCount,
  coAuthorEmails,
  coAuthorSlotErrors,
  coAuthorGeneralError,
  verifyingCoAuthors,
  onCountChange,
  onSlotEmailChange,
  onVerifyAndAdd,
  onClearCoAuthorErrors,
}) {
  const { user } = useAuth()
  const authors = manuscript.authors || []
  const [authorAction, setAuthorAction] = useState(null)

  const { primaryAuthor, coAuthors } = splitManuscriptAuthors(authors, user)

  const getAuthorName = (author) => {
    const first = author?.profile_first_name || author?.first_name || ''
    const last = author?.profile_last_name || author?.last_name || ''
    return [first, last].filter(Boolean).join(' ') || author?.profile_display_name || author?.display_name || author?.profile_email || author?.email || 'Author'
  }

  const getAuthorField = (author, field) => author?.[`profile_${field}`] || author?.[field] || ''

  const handleRemoveAuthor = async (authorId) => {
    if (!authorId || authorId === primaryAuthor?.id) return
    const targetAuthor = coAuthors.find((a) => a.id === authorId)
    const targetEmail = (targetAuthor?.profile_email || targetAuthor?.email || '').toLowerCase().trim()
    setAuthorAction(`remove:${authorId}`)
    onClearCoAuthorErrors()
    try {
      await removeAuthor(manuscript.id, authorId)
      const nextAuthors = authors.filter((a) => a.id !== authorId)
      onChange({ ...manuscript, authors: nextAuthors }, { removedCoAuthorEmail: targetEmail })
    } catch (err) {
      onClearCoAuthorErrors(err.response?.data?.error || 'Could not remove this co-author.')
    } finally {
      setAuthorAction(null)
    }
  }

  const handleSetCorresponding = async (authorId) => {
    setAuthorAction(`corresponding:${authorId}`)
    onClearCoAuthorErrors()
    try {
      await updateAuthor(manuscript.id, authorId, { is_corresponding: true })
      onChange({
        ...manuscript,
        authors: authors.map((a) => ({ ...a, is_corresponding: a.id === authorId })),
      })
    } catch (err) {
      onClearCoAuthorErrors(err.response?.data?.error || 'Could not update the corresponding author.')
    } finally {
      setAuthorAction(null)
    }
  }

  const getInitials = (name) => {
    if (!name) return '??'
    return name.split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2)
  }

  const avatarColors = ['var(--color-success)', 'var(--color-info, #2E6B9E)', 'var(--color-purple, #7C3AED)']

  const coAuthorEmailSet = new Set(
    coAuthors.map((a) => (a.profile_email || a.email || '').toLowerCase().trim()).filter(Boolean)
  )

  return (
    <div>
      <h2 style={styles.sectionTitle}>Authors</h2>

      <div style={styles.coauthorNotice}>
        <i className="fas fa-info-circle" style={{ marginTop: '2px' }}></i>
        <div>
          You are automatically added as the primary author. Select the number of co-authors below (1–10) and enter their registered email addresses. Author order determines the published byline.
        </div>
      </div>

      <div style={{ ...styles.alertBanner, ...styles.alertWarning }}>
        <i className="fas fa-user-check" style={{ marginTop: '2px' }}></i>
        <div>
          <strong>Co-Author Account & Profile Check:</strong> Before adding a co-author email, make sure your co-author already has an account on the journal and has completed their profile (including Institution, Department, State, Country, and ORCID iD). If they do not have an account yet, ask them to{' '}
          <a
            href="/register"
            target="_blank"
            rel="noopener noreferrer"
            style={{ color: 'inherit', fontWeight: 700, textDecoration: 'underline' }}
          >
            create an account and complete their profile
          </a>{' '}
          first, then add their co-author email here.
        </div>
      </div>

      {/* Primary Author */}
      <div style={styles.authorChip}>
        <div style={{ ...styles.authorChipAvatar, background: 'var(--color-success)' }}>
          {getInitials(getAuthorName(primaryAuthor))}
        </div>
        <div style={styles.authorChipInfo}>
          <div style={styles.authorChipName}>
            {getAuthorName(primaryAuthor) || user?.display_name || user?.email}
            <span style={{
              fontSize: '11px',
              color: 'var(--color-success)',
              fontWeight: 600,
              marginLeft: '6px'
            }}>
              {primaryAuthor?.is_corresponding ? 'Corresponding Author' : 'Primary Author'}
            </span>
          </div>
          <div style={styles.authorChipAffil}>
            {[getAuthorField(primaryAuthor, 'institution'), getAuthorField(primaryAuthor, 'college'), getAuthorField(primaryAuthor, 'course')].filter(Boolean).join(' · ') || primaryAuthor?.email || user?.email}
          </div>
        </div>
      </div>

      {/* Co-Authors */}
      {coAuthors.map((author, index) => (
        <div key={author.id} style={styles.authorChip}>
          <div style={{
            ...styles.authorChipAvatar,
            background: avatarColors[index % avatarColors.length]
          }}>
            {getInitials(getAuthorName(author))}
          </div>
          <div style={styles.authorChipInfo}>
            <div style={styles.authorChipName}>
              {getAuthorName(author)}
              {author.is_corresponding && (
                <span style={{
                  fontSize: '11px',
                  color: 'var(--color-success)',
                  fontWeight: 600,
                  marginLeft: '6px'
                }}>
                  Corresponding
                </span>
              )}
            </div>
            <div style={styles.authorChipAffil}>
              {[getAuthorField(author, 'institution'), getAuthorField(author, 'college'), getAuthorField(author, 'course')].filter(Boolean).join(' · ') || author.email}
            </div>
          </div>
          {!author.is_corresponding && (
            <button
              style={{
                background: 'none',
                border: 'none',
                color: 'var(--color-info, #2E6B9E)',
                cursor: 'pointer',
                fontSize: '12px',
                fontWeight: 600,
                padding: '4px 8px',
                marginRight: '4px',
              }}
              onClick={() => handleSetCorresponding(author.id)}
              disabled={authorAction !== null}
              type="button"
            >
              {authorAction === `corresponding:${author.id}` ? 'Saving…' : 'Set Corresponding'}
            </button>
          )}
          <button
            style={{
              background: 'none',
              border: 'none',
              color: 'var(--color-danger)',
              cursor: 'pointer',
              fontSize: '14px',
              padding: '4px',
            }}
            onClick={() => handleRemoveAuthor(author.id)}
            disabled={authorAction !== null}
            type="button"
            aria-label={`Remove ${getAuthorName(author)}`}
          >
            {authorAction === `remove:${author.id}` ? <i className="fas fa-spinner fa-spin"></i> : <i className="fas fa-times"></i>}
          </button>
        </div>
      ))}

      {/* Co-Author Count Selector (0 / 1..10) */}
      <div style={{ marginTop: '20px' }}>
        <FormField
          label="Number of Co-Authors (1 to 10)"
          helperText={
            coAuthors.length > 0
              ? `${coAuthors.length} co-author(s) already linked. To reduce below ${coAuthors.length}, remove co-author(s) using the × button above.`
              : 'Select how many co-authors contributed to this manuscript (or choose 0 for solo authorship).'
          }
        >
          <select
            aria-label="Number of Co-Authors"
            value={coAuthorCount}
            onChange={(e) => onCountChange(parseInt(e.target.value, 10) || 0)}
            style={styles.select}
          >
            <option value={0} disabled={coAuthors.length > 0}>
              0 — No co-authors (Solo Author)
            </option>
            {Array.from({ length: MAX_CO_AUTHORS }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n} disabled={n < coAuthors.length}>
                {n} {n === 1 ? 'Co-Author' : 'Co-Authors'}
              </option>
            ))}
          </select>
        </FormField>
      </div>

      {coAuthorGeneralError && (
        <div style={{ ...styles.alertBanner, ...styles.alertDanger }}>
          <i className="fas fa-triangle-exclamation" style={{ marginTop: '2px' }}></i>
          <div>{coAuthorGeneralError}</div>
        </div>
      )}

      {/* Dynamic Co-Author Email Boxes */}
      {coAuthorCount > 0 && (
        <div style={{ marginTop: '12px' }}>
          {Array.from({ length: coAuthorCount }, (_, idx) => {
            const val = coAuthorEmails[idx] ?? ''
            const normalizedVal = val.trim().toLowerCase()
            const isVerified = Boolean(normalizedVal && coAuthorEmailSet.has(normalizedVal))
            const slotError = coAuthorSlotErrors[idx] || ''

            return (
              <FormField
                key={idx}
                label={`Co-Author ${idx + 1} Email`}
                required
                error={slotError}
                helperText={isVerified ? 'Verified journal account with completed profile.' : undefined}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', paddingRight: isVerified ? '10px' : 0 }}>
                  <input
                    type="email"
                    required
                    aria-label={`Co-Author ${idx + 1} Email`}
                    value={val}
                    readOnly={isVerified}
                    onChange={(e) => onSlotEmailChange(idx, e.target.value)}
                    placeholder={`coauthor${idx + 1}@university.edu`}
                    style={{
                      ...styles.input,
                      border: 'none',
                      background: isVerified ? 'rgba(43, 122, 75, 0.05)' : 'var(--color-surface)',
                    }}
                  />
                  {isVerified && (
                    <span style={{ color: 'var(--color-success)', fontSize: '12px', fontWeight: 600, whiteSpace: 'nowrap' }}>
                      <i className="fas fa-check-circle" style={{ marginRight: '4px' }}></i>
                      Added
                    </span>
                  )}
                </div>
              </FormField>
            )
          })}

          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '8px' }}>
            <Button variant="secondary" onClick={onVerifyAndAdd} loading={verifyingCoAuthors}>
              <i className="fas fa-user-plus" style={{ marginRight: '6px' }}></i>
              Verify & Add Co-Authors
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}

// Step 3: Files
function StepFiles({ manuscript, onChange, errors }) {
  const [uploading, setUploading] = useState(null)
  const [removing, setRemoving] = useState(null)
  const [uploadError, setUploadError] = useState(null)

  const handleFileRemove = async (fileId) => {
    if (!manuscript.id || !fileId) return
    setRemoving(fileId)
    setUploadError(null)
    try {
      await deleteManuscriptFile(manuscript.id, fileId)
      const updated = await getManuscript(manuscript.id)
      onChange(updated)
    } catch (err) {
      console.error('Failed to remove file:', err)
      setUploadError(err.response?.data?.error || err.message || 'Failed to remove file')
    } finally {
      setRemoving(null)
    }
  }

  const handleFileSelect = async (file, fileType) => {
    if (!file || !manuscript.id) return
    setUploadError(null)

    if (fileType === 'main_manuscript') {
      const ext = file.name?.split('.').pop()?.toLowerCase()
      if (ext !== 'docx') {
        setUploadError('Main manuscript file must be in Microsoft Word (.docx) format.')
        return
      }
      if (file.size > 20 * 1024 * 1024) {
        setUploadError('Manuscript file size must not exceed 20 MB.')
        return
      }
    }

    setUploading(fileType)
    try {
      const sig = await requestSignature(manuscript.id, manuscript.current_version_id || 'current', fileType)
      
      const formData = new FormData()
      formData.append('file', file)
      formData.append('api_key', sig.api_key)
      formData.append('timestamp', sig.timestamp)
      formData.append('signature', sig.signature)
      formData.append('folder', sig.folder)
      formData.append('public_id', sig.public_id)

      const uploadRes = await fetch(`https://api.cloudinary.com/v1_1/${sig.cloud_name}/auto/upload`, {
        method: 'POST',
        body: formData,
      })
      
      const uploadData = await uploadRes.json()
      if (!uploadRes.ok) throw new Error(uploadData.error?.message || 'Upload failed')

      await confirmUpload(manuscript.id, manuscript.current_version_id || 'current', {
        file_type: fileType,
        original_filename: file.name,
        public_id: uploadData.public_id,
        resource_type: uploadData.resource_type,
        format: uploadData.format,
        mime_type: file.type,
        file_size_bytes: uploadData.bytes,
        sha256_checksum: null,
      })
      const updated = await getManuscript(manuscript.id)
      onChange(updated)
    } catch (err) {
      console.error(err)
      setUploadError(err.response?.data?.error || err.message || 'Upload failed')
    } finally {
      setUploading(null)
    }
  }

  const mainFile = (manuscript.files || []).find((f) => f.file_type === 'main_manuscript')
  const suppFiles = (manuscript.files || []).filter((f) => f.file_type === 'supplementary')

  const getFileIcon = (filename) => {
    const ext = filename?.split('.').pop()?.toLowerCase()
    if (ext === 'docx' || ext === 'doc') return { icon: 'fa-file-word', color: 'var(--color-info, #2E6B9E)', bg: 'rgba(46, 107, 158, 0.08)' }
    if (ext === 'pdf') return { icon: 'fa-file-pdf', color: 'var(--color-danger)', bg: 'rgba(184, 51, 51, 0.08)' }
    if (['xlsx', 'csv'].includes(ext)) return { icon: 'fa-file-excel', color: 'var(--color-success)', bg: 'rgba(43, 122, 75, 0.08)' }
    if (['png', 'jpg', 'jpeg', 'svg'].includes(ext)) return { icon: 'fa-file-image', color: 'var(--color-info, #2E6B9E)', bg: 'rgba(46, 107, 158, 0.08)' }
    return { icon: 'fa-file', color: 'var(--color-text-muted)', bg: 'var(--color-vellum, #F9F8F6)' }
  }

  const mainFileName = mainFile?.original_filename || mainFile?.original_name || ''
  const isMainFileDocx = mainFileName.split('.').pop()?.toLowerCase() === 'docx'

  return (
    <div>
      <h2 style={styles.sectionTitle}>Manuscript Files</h2>
      
      <FormField label="Manuscript File" required error={errors.main_manuscript || uploadError}>
        {mainFile ? (
          <div>
            <div style={styles.fileItem}>
              <div style={{ 
                ...styles.fileItemIcon, 
                background: getFileIcon(mainFileName).bg,
                color: getFileIcon(mainFileName).color,
              }}>
                <i className={`fas ${getFileIcon(mainFileName).icon}`}></i>
              </div>
              <div style={styles.fileItemInfo}>
                <div style={styles.fileItemName}>{mainFileName}</div>
                <div style={styles.fileItemMeta}>
                  {(mainFile.file_size_bytes / 1024 / 1024).toFixed(1)} MB — Uploaded
                </div>
              </div>
              {isMainFileDocx ? (
                <span style={{ color: 'var(--color-success)', fontWeight: 600, fontSize: '13px', marginRight: '8px' }}>
                  <i className="fas fa-check-circle" style={{ marginRight: '4px' }}></i>
                  Valid .docx
                </span>
              ) : (
                <span style={{ color: 'var(--color-danger)', fontWeight: 600, fontSize: '12px', marginRight: '8px' }}>
                  <i className="fas fa-exclamation-triangle" style={{ marginRight: '4px' }}></i>
                  Must be .docx
                </span>
              )}
              <button
                type="button"
                onClick={() => handleFileRemove(mainFile.id)}
                disabled={removing === mainFile.id}
                style={{
                  background: 'rgba(184, 51, 51, 0.08)',
                  border: '1px solid rgba(184, 51, 51, 0.3)',
                  color: 'var(--color-danger)',
                  cursor: removing === mainFile.id ? 'not-allowed' : 'pointer',
                  borderRadius: '6px',
                  padding: '6px 12px',
                  fontSize: '12px',
                  fontWeight: 600,
                  display: 'flex',
                  alignItems: 'center',
                  gap: '4px',
                  opacity: removing === mainFile.id ? 0.6 : 1,
                  flexShrink: 0,
                }}
              >
                {removing === mainFile.id ? (
                  <i className="fas fa-spinner fa-spin"></i>
                ) : (
                  <i className="fas fa-trash-can"></i>
                )}
                Remove
              </button>
            </div>
            {!isMainFileDocx && (
              <div style={{ ...styles.formHint, color: 'var(--color-danger)', marginTop: '8px', fontWeight: 500 }}>
                <i className="fas fa-circle-exclamation" style={{ marginRight: '4px' }}></i>
                This manuscript file is not a Microsoft Word (.docx) document. Please remove it and upload a .docx file.
              </div>
            )}
          </div>
        ) : (
          <FileUpload
            accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            validate={(f) => {
              const ext = f.name?.split('.').pop()?.toLowerCase()
              if (ext !== 'docx') {
                return 'Only Microsoft Word (.docx) files are accepted for the manuscript.'
              }
              if (f.size > 20 * 1024 * 1024) {
                return 'Manuscript file size must not exceed 20 MB.'
              }
              return null
            }}
            onFileSelect={(f) => handleFileSelect(f, 'main_manuscript')}
            label={
              <div>
                <div style={styles.uploadIcon}>
                  <i className="fas fa-file-word" style={{ color: 'var(--color-citation-gold-dark, #C4A24C)' }}></i>
                </div>
                <div style={styles.uploadText}>Click to upload your manuscript (.docx)</div>
                <div style={styles.uploadHint}>Microsoft Word (.docx) only, max 20 MB. Ensure all figures and tables are embedded.</div>
                {uploading === 'main_manuscript' && (
                  <div style={{ ...styles.uploadHint, color: 'var(--color-info, #2E6B9E)', marginTop: '8px' }}>
                    <i className="fas fa-spinner fa-spin" style={{ marginRight: '6px' }}></i>
                    Uploading manuscript (.docx)...
                  </div>
                )}
              </div>
            }
          />
        )}
      </FormField>
      
      <FormField label="Supplementary Files (optional)" helperText="ZIP, XLSX, CSV, or individual image files.">
        {suppFiles.length > 0 && (
          <div style={{ marginBottom: '12px' }}>
            {suppFiles.map((f, i) => (
              <div key={i} style={styles.fileItem}>
                <div style={{ 
                  ...styles.fileItemIcon, 
                  background: getFileIcon(f.original_name).bg,
                  color: getFileIcon(f.original_name).color,
                }}>
                  <i className={`fas ${getFileIcon(f.original_name).icon}`}></i>
                </div>
                <div style={styles.fileItemInfo}>
                  <div style={styles.fileItemName}>{f.original_name}</div>
                  <div style={styles.fileItemMeta}>
                    {(f.file_size_bytes / 1024 / 1024).toFixed(1)} MB — Uploaded
                  </div>
                </div>
                <span style={{ color: 'var(--color-success)', fontWeight: 600, fontSize: '13px', marginRight: '8px' }}>
                  <i className="fas fa-check-circle"></i>
                </span>
                <button
                  type="button"
                  onClick={() => handleFileRemove(f.id)}
                  disabled={removing === f.id}
                  style={{
                    background: 'rgba(184, 51, 51, 0.08)',
                    border: '1px solid rgba(184, 51, 51, 0.3)',
                    color: 'var(--color-danger)',
                    cursor: removing === f.id ? 'not-allowed' : 'pointer',
                    borderRadius: '6px',
                    padding: '6px 12px',
                    fontSize: '12px',
                    fontWeight: 600,
                    display: 'flex',
                    alignItems: 'center',
                    gap: '4px',
                    opacity: removing === f.id ? 0.6 : 1,
                    flexShrink: 0,
                  }}
                >
                  {removing === f.id ? (
                    <i className="fas fa-spinner fa-spin"></i>
                  ) : (
                    <i className="fas fa-trash-can"></i>
                  )}
                  Remove
                </button>
              </div>
            ))}
          </div>
        )}
        <FileUpload
          accept=".pdf,.doc,.docx,.xlsx,.csv,.png,.jpg,.jpeg,.zip"
          multiple
          onFileSelect={(files) => {
            if (Array.isArray(files)) {
              files.forEach((f) => handleFileSelect(f, 'supplementary'))
            }
          }}
          label={
            <div>
              <div style={styles.uploadIcon}>
                <i className="fas fa-paperclip"></i>
              </div>
              <div style={styles.uploadText}>Click to upload supplementary files</div>
              <div style={styles.uploadHint}>ZIP, XLSX, CSV, images. Multiple files can be uploaded.</div>
              {uploading === 'supplementary' && (
                <div style={{ ...styles.uploadHint, color: 'var(--color-info, #2E6B9E)', marginTop: '8px' }}>
                  <i className="fas fa-spinner fa-spin" style={{ marginRight: '6px' }}></i>
                  Uploading files...
                </div>
              )}
            </div>
          }
        />
      </FormField>
    </div>
  )
}

// Step 4: Metadata & Declarations
function StepMetadata({ manuscript, onChange, errors, onBlurSave }) {
  const handleChange = (field, value) => {
    onChange({ ...manuscript, [field]: value })
  }

  return (
    <div>
      <h2 style={styles.sectionTitle}>Metadata and Declarations</h2>
      
      <FormField label="Conflict of Interest" required error={errors.conflict_of_interest}>
        <textarea
          value={manuscript.conflict_of_interest || ''}
          onChange={(e) => handleChange('conflict_of_interest', e.target.value)}
          onBlur={onBlurSave}
          placeholder="Declare any financial, personal, or professional conflicts of interest. Write 'None declared' if none apply."
          style={styles.textarea}
        />
      </FormField>
      
      <FormField label="Ethics Approval" required error={errors.ethics_approval}>
        <textarea
          value={manuscript.ethics_approval || ''}
          onChange={(e) => handleChange('ethics_approval', e.target.value)}
          onBlur={onBlurSave}
          placeholder="If your research involves human or animal subjects, provide the ethics committee name and reference number. If not applicable, state 'Not applicable.'"
          style={styles.textarea}
        />
      </FormField>
      
      <FormField label="Funding Information" helperText="List all funding sources with grant numbers.">
        <textarea
          value={manuscript.funding || ''}
          onChange={(e) => handleChange('funding', e.target.value)}
          onBlur={onBlurSave}
          placeholder="List all funding sources with grant numbers. Write 'No external funding' if none."
          style={{ ...styles.textarea, minHeight: '60px' }}
        />
      </FormField>
      
      <FormField label="Acknowledgements">
        <textarea
          value={manuscript.acknowledgements || ''}
          onChange={(e) => handleChange('acknowledgements', e.target.value)}
          onBlur={onBlurSave}
          placeholder="Acknowledge anyone who contributed but does not qualify for authorship."
          style={{ ...styles.textarea, minHeight: '60px' }}
        />
      </FormField>
      
      <FormField label="Data Availability Statement">
        <textarea
          value={manuscript.data_availability || ''}
          onChange={(e) => handleChange('data_availability', e.target.value)}
          onBlur={onBlurSave}
          placeholder="Describe where the data/code used in this study can be accessed."
          style={{ ...styles.textarea, minHeight: '60px' }}
        />
      </FormField>
    </div>
  )
}

// Step 5: Review
function StepReview({ manuscript }) {
  const getAuthorName = (author) => {
    const first = author?.profile_first_name || author?.first_name || ''
    const last = author?.profile_last_name || author?.last_name || ''
    return [first, last].filter(Boolean).join(' ') || author?.profile_display_name || author?.display_name || author?.profile_email || author?.email || 'Author'
  }

  const getAuthorField = (author, field) => author?.[`profile_${field}`] || author?.[field] || ''

  const issues = []
  if (!manuscript?.title?.trim()) issues.push('Title is missing (Basic Information)')
  if (!manuscript?.abstract?.trim()) issues.push('Abstract is missing (Basic Information)')
  if (!manuscript?.category_id && !manuscript?.category_name && !manuscript?.category) issues.push('Subject / Category is not selected (Basic Information)')
  if (!manuscript?.article_type) issues.push('Article Type is not selected (Basic Information)')
  const kws = Array.isArray(manuscript?.keywords)
    ? manuscript.keywords
    : typeof manuscript?.keywords === 'string' && manuscript.keywords.trim()
    ? manuscript.keywords.split(',').map((k) => k.trim()).filter(Boolean)
    : []
  if (kws.length === 0) issues.push('Keywords are missing (Basic Information)')
  const mainFiles = (manuscript?.files || []).filter((f) => f.file_type === 'main_manuscript')
  if (mainFiles.length === 0) {
    issues.push('Main manuscript file is missing (Manuscript Files)')
  } else {
    const invalidDocx = mainFiles.some((f) => {
      const fname = f.original_filename || f.original_name || ''
      const ext = fname.split('.').pop()?.toLowerCase()
      return ext !== 'docx'
    })
    if (invalidDocx) {
      issues.push('Main manuscript file must be in Microsoft Word (.docx) format (Manuscript Files)')
    }
  }
  if (!manuscript?.conflict_of_interest?.trim()) issues.push('Conflict of Interest statement is missing (Metadata & Declarations)')
  if (!manuscript?.ethics_approval?.trim()) issues.push('Ethics Approval statement is missing (Metadata & Declarations)')

  return (
    <div>
      <h2 style={styles.sectionTitle}>Review Your Submission</h2>
      
      <div style={{ ...styles.alertBanner, ...styles.alertInfo }}>
        <i className="fas fa-info-circle" style={{ marginTop: '2px' }}></i>
        <div>Review all information below before submitting. You can still go back to make changes.</div>
      </div>

      {issues.length > 0 ? (
        <div style={{ ...styles.alertBanner, ...styles.alertWarning }}>
          <i className="fas fa-exclamation-triangle" style={{ marginTop: '2px' }}></i>
          <div>
            <strong>Incomplete Fields:</strong> Several required fields are incomplete. Please return to the relevant steps before submitting:
            <ul style={{ margin: '6px 0 0 18px', padding: 0 }}>
              {issues.map((issue, idx) => (
                <li key={idx}>{issue}</li>
              ))}
            </ul>
          </div>
        </div>
      ) : (
        <div style={{ ...styles.alertBanner, ...styles.alertSuccess }}>
          <i className="fas fa-check-circle" style={{ marginTop: '2px' }}></i>
          <div>
            <strong>All required sections are complete.</strong> Please double-check your submission details below.
          </div>
        </div>
      )}
      
      <div style={styles.reviewSection}>
        <div style={styles.reviewLabel}>Title</div>
        <div style={{ fontSize: '15px', fontWeight: 600 }}>{manuscript.title || <span style={{ color: 'var(--color-text-muted)', fontWeight: 400 }}>Not provided yet</span>}</div>
      </div>
      
      <div style={styles.reviewSection}>
        <div style={styles.reviewLabel}>Abstract</div>
        <div style={{ whiteSpace: 'pre-wrap' }}>{manuscript.abstract || <span style={{ color: 'var(--color-text-muted)' }}>Not provided yet</span>}</div>
      </div>

      <div style={styles.reviewSection}>
        <div style={styles.reviewLabel}>Subject / Category</div>
        <div>{manuscript.category_name || manuscript.category || <span style={{ color: 'var(--color-text-muted)' }}>Not selected</span>}</div>
      </div>

      <div style={styles.reviewSection}>
        <div style={styles.reviewLabel}>Article Type</div>
        <div>{manuscript.article_type || <span style={{ color: 'var(--color-text-muted)' }}>Not selected</span>}</div>
      </div>
      
      <div style={styles.reviewSection}>
        <div style={styles.reviewLabel}>Keywords</div>
        <div>
          {kws.length > 0
            ? (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '4px' }}>
                {kws.map((kw, i) => (
                  <span key={i} style={styles.tag}>{kw}</span>
                ))}
              </div>
            )
            : <span style={{ color: 'var(--color-text-muted)' }}>Not provided</span>}
        </div>
      </div>
      
      <div style={styles.reviewSection}>
        <div style={styles.reviewLabel}>Authors</div>
        <div>
          {(manuscript.authors || []).length > 0 ? (
            manuscript.authors.map((a, i) => (
              <div key={a.id || i} style={{ marginBottom: '14px', padding: '10px 12px', border: '1px solid var(--color-rule-grey)', borderRadius: '8px', background: 'var(--color-surface)' }}>
                <div style={{ fontWeight: 700, display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span>{getAuthorName(a)}</span>
                  {a.is_corresponding && (
                    <span style={{ color: 'var(--color-success)', fontSize: '12px', fontWeight: 600 }}>
                      (Corresponding)
                    </span>
                  )}
                </div>
                <div style={{ fontSize: '13px', color: 'var(--color-text-muted)', display: 'grid', gap: '3px', marginTop: '5px' }}>
                  {(a.profile_email || a.email) && <div>Email: {a.profile_email || a.email}</div>}
                  {getAuthorField(a, 'institution') && <div>Institute: {getAuthorField(a, 'institution')}</div>}
                  {getAuthorField(a, 'college') && <div>College: {getAuthorField(a, 'college')}</div>}
                  {getAuthorField(a, 'department') && <div>Department: {getAuthorField(a, 'department')}</div>}
                  {getAuthorField(a, 'state') && <div>State: {getAuthorField(a, 'state')}</div>}
                  {getAuthorField(a, 'country') && <div>Country: {getAuthorField(a, 'country')}</div>}
                  {getAuthorField(a, 'course') && <div>Course: {getAuthorField(a, 'course')}</div>}
                  {getAuthorField(a, 'orcid_id') && <div>ORCID: {getAuthorField(a, 'orcid_id')}</div>}
                </div>
              </div>
            ))
          ) : (
            <span style={{ color: 'var(--color-text-muted)' }}>No co-authors</span>
          )}
        </div>
      </div>
      
      <div style={styles.reviewSection}>
        <div style={styles.reviewLabel}>Files</div>
        <div>
          {(manuscript.files || []).length > 0 ? (
            manuscript.files.map((f, i) => (
              <div key={i} style={{ marginBottom: '6px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <i className="fas fa-file" style={{ color: 'var(--color-text-muted)' }}></i>
                <strong>{f.original_name}</strong>
                <span style={{ color: 'var(--color-text-muted)', fontSize: '12px' }}>
                  ({f.file_type?.replace(/_/g, ' ')}) — {(f.file_size_bytes / 1024 / 1024).toFixed(1)} MB
                </span>
              </div>
            ))
          ) : (
            <span style={{ color: 'var(--color-text-muted)' }}>No files uploaded</span>
          )}
        </div>
      </div>
      
      <div style={styles.reviewSection}>
        <div style={styles.reviewLabel}>Declarations & Metadata</div>
        <div style={{ display: 'grid', gap: '8px' }}>
          <div>
            <strong>Conflict of Interest:</strong>{' '}
            {manuscript.conflict_of_interest || <span style={{ color: 'var(--color-text-muted)' }}>Not completed</span>}
          </div>
          <div>
            <strong>Ethics Approval:</strong>{' '}
            {manuscript.ethics_approval || <span style={{ color: 'var(--color-text-muted)' }}>Not completed</span>}
          </div>
          <div>
            <strong>Funding Information:</strong>{' '}
            {manuscript.funding || <span style={{ color: 'var(--color-text-muted)' }}>None declared</span>}
          </div>
          <div>
            <strong>Acknowledgements:</strong>{' '}
            {manuscript.acknowledgements || <span style={{ color: 'var(--color-text-muted)' }}>None</span>}
          </div>
          <div>
            <strong>Data Availability:</strong>{' '}
            {manuscript.data_availability || <span style={{ color: 'var(--color-text-muted)' }}>Not provided</span>}
          </div>
        </div>
      </div>
    </div>
  )
}

// Step 6: Submit
function StepSubmit({ manuscript, declarations, onDeclarationChange, onSubmit, submitting, errors }) {
  const allChecked = declarations.originality && declarations.ethics && declarations.conflicts && declarations.authorship

  return (
    <div>
      <h2 style={styles.sectionTitle}>Submit Manuscript</h2>
      
      <div style={styles.submitContainer}>
        <div style={styles.submitIcon}>
          <i className="fas fa-paper-plane"></i>
        </div>
        <div style={styles.submitTitle}>Ready to Submit</div>
        <p style={styles.submitDesc}>
          By submitting, you confirm that this manuscript is original, has not been published elsewhere, and all authors have approved the submission and order.
        </p>
        
        <div style={{ ...styles.alertBanner, ...styles.alertInfo, textAlign: 'left', maxWidth: '500px', margin: '0 auto 24px' }}>
          <i className="fas fa-shield-halved" style={{ marginTop: '2px' }}></i>
          <div>
            <strong>Declaration:</strong> I confirm this manuscript is original work, all authors have approved this submission, and I accept the journal's submission policies and terms.
          </div>
        </div>
        
        <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px', cursor: 'pointer', fontSize: '14px', fontWeight: 600, marginBottom: '24px' }}>
          <input
            type="checkbox"
            style={styles.checkboxInput}
            checked={allChecked}
            onChange={(e) => {
              const checked = e.target.checked
              onDeclarationChange({
                originality: checked,
                ethics: checked,
                conflicts: checked,
                authorship: checked,
              })
            }}
          />
          I confirm the above declaration
        </label>
        
        {errors.submit && (
          <div style={{ ...styles.alertBanner, ...styles.alertDanger, maxWidth: '500px', margin: '0 auto 16px' }}>
            <i className="fas fa-triangle-exclamation"></i>
            <div>{errors.submit}</div>
          </div>
        )}
        
        <Button
          variant="primary"
          size="lg"
          loading={submitting}
          disabled={!allChecked}
          onClick={onSubmit}
        >
          <i className="fas fa-paper-plane" style={{ marginRight: '8px' }}></i>
          Submit Manuscript
        </Button>
      </div>
    </div>
  )
}

// Main Wizard Component
export default function SubmissionWizard() {
  const { id } = useParams()
  const navigate = useNavigate()
  const { user } = useAuth()

  const [step, setStep] = useState(0)
  const [manuscript, setManuscript] = useState(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [errors, setErrors] = useState({})
  const [coAuthorCount, setCoAuthorCount] = useState(0)
  const [coAuthorEmails, setCoAuthorEmails] = useState([])
  const [coAuthorSlotErrors, setCoAuthorSlotErrors] = useState({})
  const [coAuthorGeneralError, setCoAuthorGeneralError] = useState('')
  const [verifyingCoAuthors, setVerifyingCoAuthors] = useState(false)
  const [declarations, setDeclarations] = useState({
    originality: false,
    ethics: false,
    conflicts: false,
    authorship: false,
  })

  const currentUserId = user?.id || user?.uid || ''
  const currentUserEmail = user?.email || ''

  useEffect(() => {
    if (id) {
      getManuscript(id)
        .then((data) => {
          setManuscript(data)
          const { coAuthors } = splitManuscriptAuthors(data.authors || [], { id: currentUserId, email: currentUserEmail })
          const clampedCount = Math.min(coAuthors.length, MAX_CO_AUTHORS)
          setCoAuthorCount(clampedCount)
          setCoAuthorEmails(coAuthors.slice(0, clampedCount).map((a) => a.profile_email || a.email || ''))
          if (data.current_status && data.current_status !== 'draft') {
            navigate(`/author/manuscripts/${id}`)
          }
        })
        .catch(() => navigate('/author'))
        .finally(() => setLoading(false))
    } else {
      setLoading(false)
    }
  }, [id, navigate, currentUserId, currentUserEmail])

  useEffect(() => {
    if (!id) {
      const createNewDraft = async () => {
        try {
          const draft = await createDraft()
          setManuscript(draft)
          navigate(`/author/submit/${draft.id}`, { replace: true })
        } catch {
          navigate('/author')
        }
      }
      createNewDraft()
    }
  }, [id, navigate])

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const stepParam = parseInt(params.get('step'), 10)
    if (!isNaN(stepParam) && stepParam >= 0 && stepParam < STEPS.length) {
      setStep(stepParam)
    }
  }, [])

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    params.set('step', step.toString())
    window.history.replaceState({}, '', `${window.location.pathname}?${params.toString()}`)
  }, [step])

  useEffect(() => {
    if (!manuscript?.id) return
    const timeout = setTimeout(() => {
      updateManuscript(manuscript.id, {
        title: manuscript.title,
        abstract: manuscript.abstract,
        keywords: manuscript.keywords,
        category_id: manuscript.category_id,
        article_type: manuscript.article_type,
        conflict_of_interest: manuscript.conflict_of_interest,
        ethics_approval: manuscript.ethics_approval,
        funding: manuscript.funding,
        acknowledgements: manuscript.acknowledgements,
        data_availability: manuscript.data_availability,
      }).then((res) => {
        const updated = res?.data ?? res
        if (updated?.category_name && !manuscript.category_name) {
          setManuscript((prev) => ({ ...prev, category_name: updated.category_name }))
        }
      }).catch(() => {})
    }, 1000)
    return () => clearTimeout(timeout)
  }, [
    manuscript?.id,
    manuscript?.title, manuscript?.abstract, manuscript?.keywords,
    manuscript?.category_id, manuscript?.article_type,
    manuscript?.conflict_of_interest, manuscript?.ethics_approval,
    manuscript?.funding, manuscript?.acknowledgements, manuscript?.data_availability,
  ])

  const validateStep = useCallback((stepToValidate = step) => {
    const newErrors = {}
    
    if (stepToValidate === 0) {
      if (!manuscript?.title?.trim()) newErrors.title = 'Title is required'
      if (!manuscript?.abstract?.trim()) newErrors.abstract = 'Abstract is required'
      if (!manuscript?.category_id) newErrors.category_id = 'Subject / Category is required'
      if (!manuscript?.article_type) newErrors.article_type = 'Article type is required'
      const kws = Array.isArray(manuscript?.keywords)
        ? manuscript.keywords
        : typeof manuscript?.keywords === 'string' && manuscript.keywords.trim()
        ? manuscript.keywords.split(',').map((k) => k.trim()).filter(Boolean)
        : []
      if (kws.length === 0) {
        newErrors.keywords = 'At least one keyword is required'
      }
    }
    
    if (stepToValidate === 2) {
      const mainFiles = (manuscript?.files || []).filter((f) => f.file_type === 'main_manuscript')
      if (mainFiles.length === 0) {
        newErrors.main_manuscript = 'Main manuscript file is required'
      } else {
        const nonDocx = mainFiles.some((f) => {
          const fname = f.original_filename || f.original_name || ''
          const ext = fname.split('.').pop()?.toLowerCase()
          return ext !== 'docx'
        })
        if (nonDocx) {
          newErrors.main_manuscript = 'Main manuscript file must be in Microsoft Word (.docx) format'
        }
      }
    }
    
    if (stepToValidate === 3) {
      if (!manuscript?.conflict_of_interest?.trim()) newErrors.conflict_of_interest = 'Conflict of interest statement is required'
      if (!manuscript?.ethics_approval?.trim()) newErrors.ethics_approval = 'Ethics approval statement is required'
    }
    
    setErrors(newErrors)
    return Object.keys(newErrors).length === 0
  }, [step, manuscript])

  const handleSave = async () => {
    if (!manuscript?.id) return
    setSaving(true)
    try {
      const res = await updateManuscript(manuscript.id, {
        title: manuscript.title || '',
        abstract: manuscript.abstract || '',
        keywords: manuscript.keywords || [],
        category_id: manuscript.category_id || null,
        article_type: manuscript.article_type || '',
        conflict_of_interest: manuscript.conflict_of_interest || '',
        ethics_approval: manuscript.ethics_approval || '',
        funding: manuscript.funding || '',
        acknowledgements: manuscript.acknowledgements || '',
        data_availability: manuscript.data_availability || '',
      })
      const updated = res?.data ?? res
      if (updated && updated.id) {
        setManuscript((prev) => ({
          ...prev,
          ...updated,
          authors: updated.authors || prev.authors,
          files: updated.files || prev.files,
        }))
      }
    } catch {
      // silent
    } finally {
      setSaving(false)
    }
  }

  const handleCoAuthorCountChange = (newCount) => {
    const { coAuthors } = splitManuscriptAuthors(manuscript?.authors || [], user)
    const clamped = Math.max(coAuthors.length, Math.min(Math.max(0, newCount), MAX_CO_AUTHORS))
    setCoAuthorCount(clamped)
    setCoAuthorEmails((prev) =>
      Array.from({ length: clamped }, (_, i) => {
        if (coAuthors[i]) return coAuthors[i].profile_email || coAuthors[i].email || ''
        return prev[i] ?? ''
      })
    )
    setCoAuthorSlotErrors({})
    setCoAuthorGeneralError('')
  }

  const handleCoAuthorSlotEmailChange = (idx, value) => {
    setCoAuthorEmails((prev) => {
      const next = [...prev]
      next[idx] = value
      return next
    })
    setCoAuthorSlotErrors((prev) => {
      if (!prev[idx]) return prev
      const next = { ...prev }
      delete next[idx]
      return next
    })
    setCoAuthorGeneralError('')
  }

  const verifyAndSyncCoAuthors = async () => {
    if (coAuthorCount === 0) {
      setCoAuthorSlotErrors({})
      setCoAuthorGeneralError('')
      return true
    }

    const authors = manuscript?.authors || []
    const { primaryAuthor, coAuthors, currentUserEmail } = splitManuscriptAuthors(authors, user)
    const primaryAuthorEmail = (primaryAuthor?.profile_email || primaryAuthor?.email || currentUserEmail || '').toLowerCase().trim()
    const slotErrors = {}
    const seenEmails = new Map()

    for (let i = 0; i < coAuthorCount; i++) {
      const raw = (coAuthorEmails[i] ?? '').trim()
      const normalized = raw.toLowerCase()
      if (!raw) {
        slotErrors[i] = `Please enter Co-Author ${i + 1} email address.`
        continue
      }
      if (!isValidEmail(raw)) {
        slotErrors[i] = `Please enter a valid email address for Co-Author ${i + 1}.`
        continue
      }
      if (normalized === primaryAuthorEmail || (currentUserEmail && normalized === currentUserEmail)) {
        slotErrors[i] = 'You are already listed as the primary author.'
        continue
      }
      if (seenEmails.has(normalized)) {
        slotErrors[i] = `Duplicate email (already entered for Co-Author ${seenEmails.get(normalized) + 1}).`
        continue
      }
      seenEmails.set(normalized, i)
    }

    if (Object.keys(slotErrors).length > 0) {
      setCoAuthorSlotErrors(slotErrors)
      setCoAuthorGeneralError('Please fill in valid, unique email addresses for all selected co-author fields.')
      return false
    }

    const existingEmails = new Set(
      coAuthors.map((a) => (a.profile_email || a.email || '').toLowerCase().trim()).filter(Boolean)
    )
    const pendingSlots = []
    for (let i = 0; i < coAuthorCount; i++) {
      const normalized = (coAuthorEmails[i] ?? '').trim().toLowerCase()
      if (!existingEmails.has(normalized)) {
        pendingSlots.push({ idx: i, email: normalized })
      }
    }

    if (pendingSlots.length === 0) {
      setCoAuthorSlotErrors({})
      setCoAuthorGeneralError('')
      return true
    }

    setVerifyingCoAuthors(true)
    setCoAuthorGeneralError('')
    let updatedAuthors = [...authors]
    const apiErrors = {}

    for (const slot of pendingSlots) {
      try {
        const added = await addAuthor(manuscript.id, { email: slot.email })
        updatedAuthors.push({ ...added, contribution_role: '' })
      } catch (err) {
        apiErrors[slot.idx] = err.response?.data?.error || err.message || 'Could not add this co-author.'
      }
    }

    setManuscript((prev) => (prev ? { ...prev, authors: updatedAuthors } : prev))
    setVerifyingCoAuthors(false)

    if (Object.keys(apiErrors).length > 0) {
      setCoAuthorSlotErrors(apiErrors)
      setCoAuthorGeneralError('One or more co-authors could not be verified. Check that each co-author has created an account and completed their journal profile.')
      return false
    }

    setCoAuthorSlotErrors({})
    return true
  }

  const handleNext = async () => {
    if (!validateStep()) return
    if (step === 1) {
      const synced = await verifyAndSyncCoAuthors()
      if (!synced) return
    }
    if (manuscript?.id) {
      await handleSave()
    }
    if (step < STEPS.length - 1) {
      setStep(step + 1)
    }
  }

  const handlePrev = () => {
    if (step > 0) setStep(step - 1)
  }

  const handleStepClick = (index) => {
    if (index < step) setStep(index)
  }

  const handleSubmit = async () => {
    if (!validateStep(0)) {
      setStep(0)
      return
    }
    if (!(await verifyAndSyncCoAuthors())) {
      setStep(1)
      return
    }
    if (!validateStep(2)) {
      setStep(2)
      return
    }
    if (!validateStep(3)) {
      setStep(3)
      return
    }
    setSubmitting(true)
    try {
      await handleSave()
      await submitManuscript(manuscript.id)
      navigate(`/author/manuscripts/${manuscript.id}`)
    } catch (err) {
      setErrors({ ...errors, submit: err.response?.data?.error || 'Failed to submit manuscript' })
      setSubmitting(false)
    }
  }

  const handleManuscriptChange = (updated, meta = {}) => {
    setManuscript(updated)
    if (meta.removedCoAuthorEmail) {
      const { coAuthors } = splitManuscriptAuthors(updated?.authors || [], user)
      setCoAuthorEmails((prev) => {
        const filtered = prev.filter((em) => em.trim().toLowerCase() !== meta.removedCoAuthorEmail)
        setCoAuthorCount(Math.max(coAuthors.length, filtered.length))
        return filtered
      })
      setCoAuthorSlotErrors({})
      setCoAuthorGeneralError('')
    }
  }

  if (loading) {
    return (
      <div style={{ textAlign: 'center', color: 'var(--color-text-muted)', padding: '60px 0' }}>
        <i className="fas fa-spinner fa-spin" style={{ fontSize: '24px', marginBottom: '12px' }}></i>
        <div>Loading submission wizard...</div>
      </div>
    )
  }

  return (
    <div>
      {/* Page Header */}
      <div style={{ marginBottom: '24px' }}>
        <h1 style={{ fontFamily: "'Playfair Display', serif", fontSize: '28px', fontWeight: 700, color: 'var(--color-ink-navy)', marginBottom: '4px' }}>
          New Submission
        </h1>
        <p style={{ fontSize: '14px', color: 'var(--color-text-muted)' }}>
          Submit a new manuscript for peer review — progress is saved automatically
        </p>
      </div>
      
      {/* Wizard Progress */}
      <div style={styles.wizardProgress}>
        {STEPS.map((s, i) => (
          <div key={s.key} style={styles.wizardStep}>
            <div
              style={styles.wizardNum(i === step, i < step)}
              onClick={() => handleStepClick(i)}
            >
              {i < step ? <i className="fas fa-check" style={{ fontSize: '12px' }}></i> : i + 1}
            </div>
            <div style={styles.wizardStepLabel(i === step, i < step)}>{s.label}</div>
            {i < STEPS.length - 1 && (
              <div style={styles.wizardLine(i < step)}></div>
            )}
          </div>
        ))}
      </div>
      
      {/* Card with Content */}
      <div style={styles.card}>
        <div style={styles.cardBody}>
          {step === 0 && (
            <StepBasic
              manuscript={manuscript || {}}
              onChange={handleManuscriptChange}
              errors={errors}
            />
          )}
          {step === 1 && (
            <StepAuthors
              manuscript={manuscript || {}}
              onChange={handleManuscriptChange}
              coAuthorCount={coAuthorCount}
              coAuthorEmails={coAuthorEmails}
              coAuthorSlotErrors={coAuthorSlotErrors}
              coAuthorGeneralError={coAuthorGeneralError}
              verifyingCoAuthors={verifyingCoAuthors}
              onCountChange={handleCoAuthorCountChange}
              onSlotEmailChange={handleCoAuthorSlotEmailChange}
              onVerifyAndAdd={verifyAndSyncCoAuthors}
              onClearCoAuthorErrors={(msg = '') => {
                setCoAuthorSlotErrors({})
                setCoAuthorGeneralError(msg)
              }}
            />
          )}
          {step === 2 && (
            <StepFiles
              manuscript={manuscript || {}}
              onChange={handleManuscriptChange}
              errors={errors}
            />
          )}
          {step === 3 && (
            <StepMetadata
              manuscript={manuscript || {}}
              onChange={handleManuscriptChange}
              errors={errors}
              onBlurSave={handleSave}
            />
          )}
          {step === 4 && (
            <StepReview manuscript={manuscript || {}} />
          )}
          {step === 5 && (
            <StepSubmit
              manuscript={manuscript || {}}
              declarations={declarations}
              onDeclarationChange={setDeclarations}
              onSubmit={handleSubmit}
              submitting={submitting}
              errors={errors}
            />
          )}
        </div>
      </div>
      
      {/* Navigation Buttons */}
      <div style={styles.navButtons}>
        <Button variant="ghost" onClick={handlePrev} disabled={step === 0}>
          <i className="fas fa-arrow-left" style={{ marginRight: '8px' }}></i>
          Previous
        </Button>
        
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          {saving && (
            <span style={{ fontSize: '13px', color: 'var(--color-text-muted)' }}>
              <i className="fas fa-spinner fa-spin" style={{ marginRight: '6px' }}></i>
              Saving...
            </span>
          )}
          <Button variant="secondary" onClick={handleSave}>
            <i className="fas fa-save" style={{ marginRight: '6px' }}></i>
            Save Draft
          </Button>
          {step < STEPS.length - 1 ? (
            <Button variant="primary" onClick={handleNext}>
              Next Step
              <i className="fas fa-arrow-right" style={{ marginLeft: '8px' }}></i>
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  )
}
