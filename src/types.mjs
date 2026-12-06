// @ts-check
/**
 * @file Public Codexis types used by JSDoc annotations.
 * @version 0.1.0
 *
 * These are deliberately structural: the OpenAPI spec is the source of truth,
 * and the connector only relies on the fields it reads.
 */

/**
 * @typedef {'READ_ONLY'|'ISOLATED_WRITE'|'FULL_ACCESS'} CodexisCapability
 * @typedef {'CZ'|'SK'|'EU'|'AT'|'NL'|'FR'} CodexisJurisdiction
 * @typedef {'OPENAI'|'ANTHROPIC'|'OPENROUTER'|'GOOGLE'|'TENSOR_X'|'CODEXIS'} CodexisModelProvider
 * @typedef {'UP'|'DEGRADED'|'DOWN'|'UNKNOWN'} CodexisModelStatus
 */

/**
 * @typedef {Object} CodexisChatOptions
 * @property {string|null} [title]
 * @property {CodexisCapability|null} [capabilities]
 * @property {CodexisJurisdiction[]|null} [jurisdictions]
 * @property {string|null} [model]
 * @property {Record<string, string>|null} [fields]
 * @property {boolean|null} [webSearchEnabled]
 * @property {string|null} [agentId]
 * @property {string|null} [projectId]
 */

/**
 * @typedef {Object} CodexisChatStore
 * @property {(key: string) => Promise<string|null|undefined>|string|null|undefined} get
 * @property {(key: string, chatId: string) => Promise<void>|void} set
 * @property {(key: string) => Promise<void>|void} [delete]
 */

/**
 * @typedef {Object} CodexisAccount
 * @property {string} id
 * @property {string} email
 * @property {string} name
 */

/**
 * @typedef {Object} CodexisModelFeature
 * @property {string} type
 * @property {boolean} enabled
 */

/**
 * @typedef {Object} CodexisModel
 * @property {string} id
 * @property {string} label
 * @property {string} description
 * @property {CodexisModelProvider} provider
 * @property {CodexisModelStatus} status
 * @property {boolean} selected
 * @property {boolean} isDefault
 * @property {string|null} disabledReason
 * @property {string} creditUsage
 * @property {CodexisModelFeature[]} features
 */

/**
 * @typedef {Object} CodexisModelFieldOption
 * @property {string} value
 * @property {string} label
 */

/**
 * @typedef {Object} CodexisModelField
 * @property {string} key
 * @property {string} label
 * @property {string} description
 * @property {CodexisModelFieldOption[]} options
 * @property {string} value
 * @property {string} defaultValue
 * @property {boolean} disabled
 */

/**
 * @typedef {Object} CodexisModelConfiguration
 * @property {CodexisModel} model
 * @property {CodexisModelField[]} fields
 * @property {number} estimatedCostMultiplier
 * @property {number} estimatedCostDeltaPercent
 */

/**
 * @typedef {Object} CodexisJurisdictionInfo
 * @property {CodexisJurisdiction} id
 * @property {string} label
 */

/**
 * @typedef {Object} CodexisTool
 * @property {string} toolName
 * @property {string} displayName
 * @property {string} description
 * @property {string} iconUrl
 * @property {'BUILTIN'|'MCP'} kind
 * @property {string|null} source
 */

/**
 * @typedef {Object} CodexisPage
 * @property {unknown[]} items
 * @property {string|null} nextCursor
 */

/**
 * @typedef {Object} CodexisChat
 * @property {string} id
 * @property {string|null} title
 * @property {string|null} model
 * @property {Record<string,string>} fields
 * @property {string} createdAt
 * @property {string|null} modifiedAt
 * @property {boolean} pinned
 * @property {CodexisCapability} capabilities
 * @property {CodexisJurisdiction[]} jurisdictions
 * @property {boolean} webSearchEnabled
 * @property {number} contextTokens
 * @property {string|null} projectId
 * @property {string} projectFilesAccess
 * @property {unknown[]} desktopFolders
 * @property {unknown[]} connections
 */

/**
 * @typedef {Object} CodexisTextPart
 * @property {'text'} type
 * @property {string} partId
 * @property {string|null} text
 * @property {string} citedMarkdown
 * @property {CodexisCitation[]} citations
 */

/**
 * @typedef {Object} CodexisReasoningPart
 * @property {'reasoning'} type
 * @property {string} partId
 * @property {string|null} text
 * @property {string[]} summaries
 */

/**
 * @typedef {Object} CodexisToolPart
 * @property {'tool'} type
 * @property {string} partId
 * @property {string} toolCallId
 * @property {string} toolName
 * @property {'PENDING'|'COMPLETE'|'ERROR'} state
 * @property {string} startedAt
 * @property {string|null} completedAt
 * @property {Record<string, unknown>} input
 * @property {unknown[]} output
 * @property {unknown[]} sources
 */

/**
 * @typedef {Object} CodexisCitationSource
 * @property {'URL'|'FILE'} type
 * @property {string} [url]
 * @property {string} [path]
 */

/**
 * @typedef {Object} CodexisCitation
 * @property {string} citationId
 * @property {CodexisCitationSource} source
 */

/**
 * @typedef {Object} CodexisPart
 * @property {string} type
 * @property {string} partId
 * @property {string|null} [text]
 * @property {string} [citedMarkdown]
 * @property {CodexisCitation[]} [citations]
 * @property {string} [toolCallId]
 * @property {string} [toolName]
 * @property {'PENDING'|'COMPLETE'|'ERROR'} [state]
 * @property {Record<string, unknown>} [input]
 * @property {unknown[]} [output]
 * @property {unknown} [file]
 * @property {unknown} [skill]
 * @property {unknown} [agent]
 */

/**
 * @typedef {Object} CodexisMessage
 * @property {string} chatId
 * @property {string} messageId
 * @property {'user'|'assistant'|'error'} role
 * @property {string} createdAt
 * @property {boolean} streaming
 * @property {'streaming'|'completed'|'stopped'} status
 * @property {CodexisPart[]} parts
 */

/**
 * @typedef {Object} CodexisExecutionState
 * @property {'running'|'idle'} state
 */

/**
 * @typedef {Object} CodexisSubagentProgress
 * @property {string} toolCallId
 * @property {string|null} parentToolCallId
 * @property {string} agentName
 * @property {'running'|'completed'|'failed'} state
 * @property {string} startedAt
 * @property {string|null} finishedAt
 */

/**
 * @typedef {Object} CodexisMessageSnapshot
 * @property {string} chatId
 * @property {string} messageId
 * @property {CodexisExecutionState} execution
 * @property {CodexisMessage|null} message
 * @property {{items: CodexisSubagentProgress[], nextCursor: string|null}} subagents
 */

/**
 * @typedef {Object} CodexisReceipt
 * @property {string} chatId
 * @property {string} userMessageId
 * @property {string} assistantMessageId
 */

/**
 * @typedef {Object} CodexisInteractionOption
 * @property {number} position
 * @property {string|null} label
 * @property {string|null} description
 * @property {boolean} recommended
 */

/**
 * @typedef {Object} CodexisInteraction
 * @property {'question'} type
 * @property {string} chatId
 * @property {string} messageId
 * @property {string} toolCallId
 * @property {string} revision
 * @property {'open'|'unavailable'} availability
 * @property {string} question
 * @property {boolean} multiSelect
 * @property {CodexisInteractionOption[]} options
 */

/**
 * @typedef {Object} CodexisAnswer
 * @property {string} revision
 * @property {number[]} [selectedPositions]
 * @property {string} [freeText]
 * @property {string[]} [attachmentIds]
 */

/**
 * @typedef {Object} CodexisAttachment
 * @property {string} id
 * @property {string} name
 * @property {number} size
 * @property {string} createdAt
 * @property {string} contentUrl
 */

/**
 * @typedef {Object} CodexisTurnResult
 * @property {string} chatId
 * @property {string} messageId
 * @property {'completed'|'stopped'|'failed'} status
 * @property {string} text
 * @property {string} citedMarkdown
 * @property {CodexisPart[]} parts
 * @property {CodexisCitation[]} citations
 * @property {CodexisMessage|null} message
 * @property {number} elapsedMs
 */

/**
 * @typedef {Object} CodexisStreamEvent
 * @property {string} type
 * @property {string} [partId]
 * @property {string} [content]
 * @property {string} [text]
 * @property {string} [citedMarkdown]
 * @property {CodexisMessageSnapshot} [snapshot]
 * @property {CodexisInteraction} [interaction]
 * @property {CodexisTurnResult} [result]
 * @property {CodexisCitation} [citation]
 * @property {CodexisPart} [part]
 * @property {string} [toolName]
 * @property {string} [toolCallId]
 * @property {'PENDING'|'COMPLETE'|'ERROR'} [state]
 * @property {number} [attempt]
 * @property {unknown} [error]
 */

/**
 * A model setting value accepted by the v1 `POST /chats` request.
 * @typedef {Object} CodexisV1ModelSettingValue
 * @property {string} key
 * @property {string} value
 */

/**
 * @typedef {Object} CodexisV1ChatRequest
 * @property {string} [chatId] - Continue an existing chat; omit to create one.
 * @property {string} [model]
 * @property {CodexisV1ModelSettingValue[]} [settings]
 * @property {boolean} [webSearchEnabled]
 * @property {string} input
 * @property {string[]} [skillIds]
 * @property {string} [agentId]
 * @property {string[]} [attachmentIds]
 * @property {CodexisJurisdiction[]} [jurisdictions]
 */

/**
 * @typedef {Object} CodexisV1Source
 * @property {'URL'|'FILE'} type
 * @property {string} [url]
 * @property {string} [path]
 */

/**
 * @typedef {Object} CodexisV1Citation
 * @property {string} citationId
 * @property {CodexisV1Source} source
 */

/**
 * @typedef {Object} CodexisV1MessagePart
 * @property {string} partId
 * @property {'TEXT'|'REASONING'|'TOOL'|'WEB_SEARCH'|'SKILL'|'AGENT'|'FILE'} type
 * @property {string} [content]
 * @property {CodexisV1Citation[]} [citations]
 * @property {string} [toolName]
 * @property {string} [toolCallId]
 * @property {'PENDING'|'COMPLETE'|'ERROR'} [state]
 * @property {string} [query]
 * @property {CodexisV1Source[]} [sources]
 */

/**
 * @typedef {Object} CodexisV1ChatResponse
 * @property {string} id - The assistant message id.
 * @property {string} chatId
 * @property {'in_progress'|'completed'} status
 * @property {string} createdAt
 * @property {string} [model]
 * @property {string} [text]
 * @property {CodexisV1MessagePart[]} [parts]
 */

/**
 * @typedef {Object} CodexisV1StreamEvent
 * @property {string} event
 * @property {CodexisV1ChatResponse} data
 */

/**
 * @typedef {Object} CodexisV1ChatSummary
 * @property {string} chatId
 * @property {string} [title]
 * @property {'in_progress'|'completed'} [status]
 * @property {string} [createdAt]
 * @property {string} [modifiedAt]
 * @property {string} [model]
 * @property {boolean} [pinned]
 * @property {boolean} [webSearchEnabled]
 * @property {CodexisJurisdiction[]} [jurisdictions]
 */

/**
 * @typedef {Object} CodexisV1ChatMessage
 * @property {string} id
 * @property {'USER'|'ASSISTANT'} role
 * @property {'in_progress'|'completed'} [status]
 * @property {string} [createdAt]
 * @property {string} [text]
 * @property {CodexisV1MessagePart[]} [parts]
 */

/**
 * @typedef {Object} CodexisV1ChatPage
 * @property {CodexisV1ChatSummary[]} chats
 * @property {number} offset
 * @property {number} limit
 * @property {number} totalCount
 */

/**
 * @typedef {Object} CodexisV1ChatDetail
 * @property {CodexisV1ChatSummary} chat
 * @property {CodexisV1ChatMessage[]} messages
 */

/**
 * @typedef {Object} CodexisV1File
 * @property {string} name
 * @property {string} path
 * @property {number} size
 */

/**
 * @typedef {Object} CodexisV1FileEntry
 * @property {string} name
 * @property {string} path
 * @property {'FILE'|'DIRECTORY'|'SYMLINK'|'OTHER'} type
 * @property {number} [size]
 * @property {string} [modifiedTime]
 * @property {string} [mimeType]
 */

/**
 * @typedef {Object} CodexisV1DirectoryListing
 * @property {string} path
 * @property {CodexisV1FileEntry[]} entries
 * @property {number} totalEntries
 */

/**
 * @typedef {Object} CodexisV1Attachment
 * @property {string} id
 * @property {string} name
 * @property {number} size
 * @property {string} createdAt
 */

/**
 * @typedef {Object} CodexisV1ModelSettingOption
 * @property {string} value
 * @property {string} label
 */

/**
 * @typedef {Object} CodexisV1ModelSetting
 * @property {string} key
 * @property {string} label
 * @property {string} [description]
 * @property {CodexisV1ModelSettingOption[]} [options]
 * @property {string} [defaultValue]
 */

/**
 * @typedef {Object} CodexisV1Model
 * @property {string} id
 * @property {string} label
 * @property {string} [description]
 * @property {CodexisModelProvider} provider
 * @property {CodexisModelStatus} status
 * @property {boolean} [default]
 * @property {boolean} [disabled]
 * @property {boolean} [supportsWebSearch]
 * @property {CodexisV1ModelSetting[]} [settings]
 */

/**
 * @typedef {Object} CodexisV1JurisdictionOption
 * @property {CodexisJurisdiction} id
 * @property {string} label
 */

/**
 * @typedef {Object} CodexisV1Skill
 * @property {string} id
 * @property {string} [name]
 * @property {string} [fullName]
 * @property {string} [description]
 */

/**
 * @typedef {Object} CodexisV1Agent
 * @property {string} id
 * @property {string} [name]
 * @property {string} [fullName]
 * @property {string} [description]
 */

export {};
