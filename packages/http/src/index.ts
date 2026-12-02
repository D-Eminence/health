export { createApiClient, createRequestId, retryAfterSeconds } from './client'
export { apiFailureCode, apiRouteTemplate, setApiFailureListener } from './failures'
export type { ApiFailure, ApiFailureCode, ApiFailureListener } from './failures'
export type {
  ApiClient,
  ApiClientLogger,
  ApiClientOptions,
  AuthRequirement,
  DownloadResult,
  HttpMethod,
  QueryValue,
  RequestSpec,
} from './client'
export {
  HidApiError,
  defaultCodeForStatus,
  fallbackMessageForStatus,
  isHidApiError,
  isRetryableStatus,
} from './errors'
export type { HidApiErrorOptions, HidErrorCode } from './errors'
export {
  isLowSignalMessage,
  parseErrorEnvelope,
  parseJsonBody,
  unwrapData,
} from './envelope'
export type { ParsedErrorEnvelope } from './envelope'
export {
  DEFAULT_READ_RETRY,
  NO_RETRY,
  isIdempotentMethod,
  nextDelayMs,
  parseRetryAfter,
  shouldRetry,
} from './retry'
export type { RetryPolicy } from './retry'
export {
  PLAIN,
  PlainError,
  isConnectionFailure,
  isPlainError,
  isStoppedRequest,
  plainErrorText,
  plainStatusText,
} from './plain'
export type { PlainAudience, PlainErrorOptions } from './plain'
export { assertSignedStorageUrl, uploadPresignedObject } from './upload'
export type { PresignedUpload, PresignedUploadOptions, SignedStorageUrlOptions } from './upload'
