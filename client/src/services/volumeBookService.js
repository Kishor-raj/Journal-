import apiClient from './apiClient'

export function listVolumeBooks() {
  return apiClient.get('/volume-books')
}

export function getVolumeBookDetails(year, volume) {
  return apiClient.get(`/volume-books/${year}/${volume}`)
}

export function previewVolumeBook(year, volume, orderedManuscriptIds = null) {
  return apiClient.post(`/volume-books/${year}/${volume}/preview`, {
    ordered_manuscript_ids: orderedManuscriptIds,
  })
}

export function saveVolumeBookOrder(year, volume, orderedManuscriptIds) {
  return apiClient.put(`/volume-books/${year}/${volume}/order`, {
    ordered_manuscript_ids: orderedManuscriptIds,
  })
}

export function generateVolumeBook(year, volume, orderedManuscriptIds = null) {
  return apiClient.post(`/volume-books/${year}/${volume}/generate`, {
    ordered_manuscript_ids: orderedManuscriptIds,
  })
}

export function publishVolumeBookVersion(versionId) {
  return apiClient.post(`/volume-books/versions/${versionId}/publish`, {})
}

export function retryVolumeBookVersion(versionId, forceAll = false) {
  return apiClient.post(`/volume-books/versions/${versionId}/retry`, {
    force_all: forceAll,
  })
}

export function getVolumeBookVersion(versionId) {
  return apiClient.get(`/volume-books/versions/${versionId}`)
}
