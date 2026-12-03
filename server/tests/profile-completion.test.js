import { describe, it, expect, vi } from 'vitest'
import { isUserProfileComplete, findSession } from '../src/modules/auth/auth.service.js'
import { getMe } from '../src/modules/auth/auth.controller.js'
import pool from '../src/config/db.js'

describe('Profile Completion Verification', () => {
  it('returns true when institution, department, state, country, and orcid_id are filled', () => {
    const completeUser = {
      institution: 'Stanford University',
      department: 'Computer Science',
      state: 'California',
      country: 'United States',
      orcid_id: '0000-0002-1825-0097',
    }
    expect(isUserProfileComplete(completeUser)).toBe(true)
  })

  it('returns true when optional fields (college, course) are missing/null/empty', () => {
    const userWithoutOptionalFields = {
      institution: 'MIT',
      college: null,
      department: 'Physics',
      state: 'Massachusetts',
      country: 'USA',
      orcid_id: '0000-0001-5109-3700',
      course: '',
    }
    expect(isUserProfileComplete(userWithoutOptionalFields)).toBe(true)
  })

  it('returns false when institution is missing', () => {
    const user = {
      institution: '',
      department: 'Physics',
      state: 'Massachusetts',
      country: 'USA',
      orcid_id: '0000-0002-1825-0097',
    }
    expect(isUserProfileComplete(user)).toBe(false)
  })

  it('returns false when department is missing', () => {
    const user = {
      institution: 'MIT',
      department: '   ',
      state: 'Massachusetts',
      country: 'USA',
      orcid_id: '0000-0002-1825-0097',
    }
    expect(isUserProfileComplete(user)).toBe(false)
  })

  it('returns false when state is missing', () => {
    const user = {
      institution: 'MIT',
      department: 'Physics',
      state: null,
      country: 'USA',
      orcid_id: '0000-0002-1825-0097',
    }
    expect(isUserProfileComplete(user)).toBe(false)
  })

  it('returns false when country is missing', () => {
    const user = {
      institution: 'MIT',
      department: 'Physics',
      state: 'Massachusetts',
      country: undefined,
      orcid_id: '0000-0002-1825-0097',
    }
    expect(isUserProfileComplete(user)).toBe(false)
  })

  it('returns false when orcid_id is missing or empty', () => {
    expect(
      isUserProfileComplete({
        institution: 'MIT',
        department: 'Physics',
        state: 'Massachusetts',
        country: 'USA',
        orcid_id: '',
      })
    ).toBe(false)
    expect(
      isUserProfileComplete({
        institution: 'MIT',
        department: 'Physics',
        state: 'Massachusetts',
        country: 'USA',
        orcid_id: null,
      })
    ).toBe(false)
  })

  it('returns false when user object is null or undefined', () => {
    expect(isUserProfileComplete(null)).toBe(false)
    expect(isUserProfileComplete(undefined)).toBe(false)
  })

  it('findSession selects u.orcid_id and getMe returns orcid_id and profile_complete: true', async () => {
    const querySpy = vi.spyOn(pool, 'query').mockResolvedValueOnce({
      rows: [
        {
          id: 'sess-1',
          uid: 'u-1',
          email: 'author@uni.edu',
          first_name: 'Jane',
          last_name: 'Doe',
          display_name: 'Dr. Jane Doe',
          role_name: 'author',
          account_status: 'active',
          institution: 'MIT',
          department: 'CS',
          state: 'MA',
          country: 'USA',
          orcid_id: '0000-0002-1825-0097',
        },
      ],
    })

    const session = await findSession('hash-1')
    expect(querySpy.mock.calls[0][0]).toContain('u.orcid_id')
    expect(session.orcid_id).toBe('0000-0002-1825-0097')

    const res = { json: vi.fn() }
    await getMe({ user: session }, res)
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        orcid_id: '0000-0002-1825-0097',
        profile_complete: true,
      })
    )
    querySpy.mockRestore()
  })
})
