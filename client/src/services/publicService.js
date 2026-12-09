import apiClient from './apiClient.js'

const noCacheOptions = { cache: 'no-store' }

export const publicService = {
  getPublishedArticles: () => apiClient.get('/public/published', noCacheOptions),
  getPublishedArticleById: (id) => apiClient.get(`/public/published/${id}`, noCacheOptions),
  getCurrentIssueArticles: () => apiClient.get('/public/current-issue', noCacheOptions),
  getFeaturedArticles: (limit = 6) => apiClient.get(`/public/featured?limit=${limit}`, noCacheOptions),
  getPublishedArticleAuthors: (manuscriptId) => apiClient.get(`/public/published/${manuscriptId}/authors`, noCacheOptions),
  getCertificateVerification: (token) => apiClient.get(`/public/verify/${token}`, noCacheOptions),
  getVolumeBooks: () => apiClient.get('/public/volume-books', noCacheOptions),
  getVolumeBook: (year, volume) => apiClient.get(`/public/volume-books/${year}/${volume}`, noCacheOptions),
}
