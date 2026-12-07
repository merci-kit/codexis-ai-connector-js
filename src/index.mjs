// @ts-check
/**
 * @file Public surface of `@merci-kit/codexis-ai-connector-js`.
 * @version 0.1.0
 *
 * Standalone client for the CODEXIS AI Agent API. It has no runtime dependency
 * on `merci-sdk`; the Merci adapter lives at `@merci-kit/codexis-ai-connector-js/merci`.
 */

export { CodexisClient, initializeCodexisClient, VERSION } from './client.mjs';
export { CodexisSession } from './session.mjs';
export { CODEXIS_EVENTS, CodexisEmitter, stampCodexisEvent } from './events.mjs';
export { PartTracker } from './stream.mjs';
export {
    CodexisError,
    CodexisConfigurationError,
    CodexisApiError,
    CodexisTransportError,
    CodexisTimeoutError,
    CodexisAbortError,
    CodexisSendUnconfirmedError,
    CodexisInteractionRequired,
    CodexisTurnFailedError,
    CodexisSessionBusyError,
    isAbortError,
} from './errors.mjs';
