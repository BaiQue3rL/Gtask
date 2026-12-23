import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import * as z from 'zod/v4'
import {
  CHECKLIST_CATEGORIES,
  CHECK_IN_MESSAGES,
  CODEX_REASONING_EFFORTS,
  CODEX_WORKER_MODELS,
  GTASK_MCP_PROTOCOL_VERSION,
  MAP_NODE_KINDS,
  SYNC_PROGRESS_PHASES,
  SUPPORTED_GAME_IDS,
  type ChecklistCategory,
  type GameId,
  type AiScheduleResearchDecision
} from '../shared/contracts'
import type { AppDatabase } from './database'
import { CheckInCommandError, type CheckInCommand } from './check-in/command'
import { availabilitySchema, deadlineReviewSchema } from './published-schedules'
import {
  ACTIVITY_TAG_DIMENSIONS,
  ACTIVITY_TAG_TAXONOMY_VERSION,
  MAX_AI_ACTIVITY_TAGS,
  MIN_AI_ACTIVITY_TAGS,
  isValidActivityTagId
} from './activity-tags'
import { listBackups } from './backup'
import { LocalCommandService, type LocalCommandResult } from './local-command-service'
import type {
  ActivityTagUpdate,
  CodexArchiveDecision,
  CodexScheduleItem,
  CodexVersionWindow
} from './sync/types'

const gameIdSchema = z.enum(SUPPORTED_GAME_IDS)
const categorySchema = z.enum(CHECKLIST_CATEGORIES)
const sectionSchema = z.enum(['events', 'cycles', 'exploration', 'custom'])
const scheduleKindSchema = z.enum(['fixed_window', 'remote_schedule'])
const mapNodeKindSchema = z.enum(MAP_NODE_KINDS)
const nullableTextSchema = z.string().max(200).nullable().optional()
const nullableDateSchema = z.string().nullable().optional()
const nullableProgressSchema = z.number().min(0).max(100).nullable().optional()
const researchDecisionSchema = z.object({
  key: z.string().min(1).max(200),
  target: z.enum(['tasks', 'events', 'cycles', 'exploration']),
  status: z.enum(['resolved', 'pending', 'excluded']),
  previousValue: z.string().max(500).nullable().optional(),
  adoptedValue: z.string().max(500).nullable().optional(),
  timeBasis: z.enum(['exact', 'nominal_maintenance', 'date_only', 'unknown']).optional(),
  reason: z.string().min(1).max(1000),
  correctionReason: z.string().min(1).max(1000).optional(),
  sources: z.array(z.object({
    url: z.string().url().refine((value) => /^https?:\/\//.test(value), '来源必须是 HTTP(S)'),
    publishedAt: z.string().max(100).optional(),
    statement: z.string().min(1).max(1000)
  }).strict()).min(1).max(10)
}).strict()
const recurrenceRuleSchema = z.string().max(200).refine(
  (value) => /^interval-days:\d{1,3}$/.test(value) ||
    /^monthly-days:[\d,]+@\d{2}:\d{2}\[Asia\/Shanghai\]$/.test(value),
  '自动周期规则格式不正确'
).nullable().optional()
const publicScheduleCategorySchema = z.enum([
  'limited_event',
  'endgame',
  'exploration'
])
const syncProgressPhaseSchema = z.enum(SYNC_PROGRESS_PHASES)
const isoDateSchema = z.string().max(50)
  .regex(/T.*(?:Z|[+-]\d{2}:\d{2})$/i, '时间必须包含 Z 或明确的 UTC 偏移量')
  .refine((value) => !Number.isNaN(Date.parse(value)), '必须是有效时间')
const httpUrlSchema = z.string().max(500).url().refine((value) => {
  const protocol = new URL(value).protocol
  return protocol === 'https:' || protocol === 'http:'
}, '只允许 HTTP/HTTPS 来源')
const activityTagIdSchema = z.string().min(1).max(80).refine(
  (value) => isValidActivityTagId(value),
  '活动标签必须引用 contract.activityTagCatalog 中已注册的稳定 ID'
)
const webEvidenceSchema = z.object({
  kind: z.literal('web').optional(),
  url: httpUrlSchema,
  platform: z.string().min(1).max(100),
  publisher: z.string().min(1).max(100),
  official: z.boolean(),
  language: z.string().min(2).max(35),
  publishedAt: isoDateSchema.nullable().optional(),
  note: z.string().max(500).optional()
}).strict()
const firstPartyObservationEvidenceSchema = z.object({
  kind: z.literal('first_party_observation'),
  observationId: z.string().uuid(),
  note: z.string().max(500).optional()
}).strict()
const publicScheduleItemSchema = z.object({
  matchItemId: z.string().min(1).max(100).optional()
    .describe('与领取任务的 matchCandidates 语义相同时填写其 itemId'),
  remoteKey: z.string().min(1).max(200)
    .describe('稳定机器身份；同一逻辑事项重复同步时保持稳定'),
  category: publicScheduleCategorySchema,
  title: z.string().min(1).max(100),
  titleSourceUrl: httpUrlSchema.optional(),
  sourceObservationId: z.string().uuid().optional()
    .describe('仅用于已有事项的时间校正；必须来自当前 job.sourceObservations'),
  activityTags: z.array(activityTagIdSchema)
    .min(MIN_AI_ACTIVITY_TAGS).max(MAX_AI_ACTIVITY_TAGS).optional()
    .describe('限时活动必填；依据玩法规则提交稳定 ID'),
  parentTitle: z.string().max(200).nullable().optional(),
  mapNodeKind: mapNodeKindSchema.nullable().optional(),
  parentRemoteKey: z.string().max(200).nullable().optional(),
  startsAt: isoDateSchema.nullable().optional()
    .describe('未开放活动须提供可靠开始时间；已开放活动可依据公告或可靠观察填写起点'),
  endsAt: isoDateSchema.nullable().optional()
    .describe('新增活动必须提供完整结束时间；旧版 deadlineReview 仅保留读取兼容'),
  deadlineReview: deadlineReviewSchema.optional(),
  availability: availabilitySchema.optional(),
  weeklyRewards: z.literal(true).optional(),
  resetRule: z.string().max(200).nullable().optional(),
  periodKey: z.string().max(200).nullable().optional(),
  scheduleKind: scheduleKindSchema.nullable().optional(),
  resetWeekday: z.number().int().min(1).max(7).nullable().optional(),
  timeZone: z.string().max(200).nullable().optional(),
  modeKey: z.string().max(200).nullable().optional(),
  recurrenceRule: recurrenceRuleSchema,
  sourceUrl: httpUrlSchema.optional(),
  confidence: z.number().min(0).max(1)
}).strict().superRefine((item, context) => {
  if (!item.sourceUrl && !item.sourceObservationId) {
    context.addIssue({ code: 'custom', message: '事项必须提供公开来源或第一方档期观察' })
  }
  if (!item.matchItemId && (!item.titleSourceUrl || !item.sourceUrl)) {
    context.addIssue({ code: 'custom', message: '新增事项必须提供名称与核心事实的公开来源' })
  }
})

const checklistFields = {
  category: categorySchema,
  title: z.string().min(1).max(100),
  activityTags: z.array(z.string().min(1).max(80)).max(5).optional(),
  progressPercent: nullableProgressSchema,
  parentTitle: nullableTextSchema,
  mapNodeKind: mapNodeKindSchema.nullable().optional(),
  parentRemoteKey: nullableTextSchema,
  startsAt: nullableDateSchema,
  endsAt: nullableDateSchema,
  resetRule: nullableTextSchema,
  scheduleKind: scheduleKindSchema.nullable().optional(),
  resetWeekday: z.number().int().min(1).max(7).nullable().optional(),
  timeZone: nullableTextSchema,
  modeKey: nullableTextSchema,
  recurrenceRule: recurrenceRuleSchema
}

function toolResult(result: LocalCommandResult | Record<string, unknown>) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
    structuredContent: result as unknown as Record<string, unknown>
  }
}

function toolError(error: unknown) {
  const message = error instanceof Error ? error.message : '未知错误'
  return {
    content: [{ type: 'text' as const, text: message }],
    structuredContent: { error: { message } },
    isError: true
  }
}

export interface LocalMcpServerOptions {
  backupDirectory?: string
  checkIn?: CheckInCommand
}

export function createLocalMcpServer(
  database: AppDatabase,
  options: LocalMcpServerOptions = {}
): McpServer {
  const commands = new LocalCommandService(database)
  const server = new McpServer({ name: 'gtask', version: '1.1.1' })

  server.registerTool(
    'describe_gtask_commands',
    {
      title: '查看 Gtask 命令能力',
      description: '返回支持的游戏、分类、版块、命令和需要显式确认的删除操作。',
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false }
    },
    async () => toolResult(commands.execute({ command: 'describe_commands' }))
  )

  server.registerTool(
    'read_gtask_checklists',
    {
      title: '读取 Gtask',
      description: '读取全部已启用游戏或指定游戏的本地清单、同步状态和可选回收站内容。',
      inputSchema: {
        gameId: gameIdSchema.optional().describe('省略时读取全部已启用游戏'),
        category: categorySchema.optional().describe('可选的事项分类筛选，仅在指定游戏时生效'),
        completed: z.boolean().optional().describe('可选的完成状态筛选，仅在指定游戏时生效'),
        includeArchived: z.boolean().optional().default(false).describe('是否包含回收站事项')
      },
      annotations: { readOnlyHint: true, openWorldHint: false }
    },
    async ({ gameId, category, completed, includeArchived }) => {
      try {
        return toolResult(
          gameId
            ? commands.execute({
                command: 'get_game_snapshot',
                gameId: gameId as GameId,
                category: category as ChecklistCategory | undefined,
                completed,
                includeArchived
              })
            : commands.execute({ command: 'get_all_snapshots', includeArchived })
        )
      } catch (error) {
        return toolError(error)
      }
    }
  )

  server.registerTool(
    'write_gtask_checklists',
    {
      title: '更新 Gtask',
      description:
        '执行新增、更新、恢复或软删除命令。先调用 describe_gtask_commands；删除必须在 request 中显式传入 confirm: true。',
      inputSchema: {
        request: z.record(z.string(), z.unknown()).describe('LocalCommandService 命令对象')
      },
      annotations: { destructiveHint: true, openWorldHint: false }
    },
    async ({ request }) => {
      try {
        return toolResult(commands.execute(request))
      } catch (error) {
        return toolError(error)
      }
    }
  )

  server.registerTool(
    'create_gtask_item',
    {
      title: '新增 Gtask 事项',
      description: '向指定游戏新增活动、周期事项、地图探索或自定义事项。字段语义与清单记录一致。',
      inputSchema: { gameId: gameIdSchema, ...checklistFields },
      annotations: { destructiveHint: false, openWorldHint: false }
    },
    async (item) => {
      try {
        return toolResult(commands.execute({ command: 'create_item', item }))
      } catch (error) {
        return toolError(error)
      }
    }
  )

  server.registerTool(
    'update_gtask_item',
    {
      title: '更新 Gtask 事项',
      description: '按事项 ID 修改名称、分类、完成状态、进度、时间或周期字段。只需传入需要改变的字段。',
      inputSchema: {
        id: z.string().min(1).max(100),
        category: categorySchema.optional(),
        title: z.string().min(1).max(100).optional(),
        activityTags: z.array(z.string().min(1).max(80)).max(5).optional(),
        completed: z.boolean().optional(),
        progressPercent: nullableProgressSchema,
        parentTitle: nullableTextSchema,
        mapNodeKind: mapNodeKindSchema.nullable().optional(),
        parentRemoteKey: nullableTextSchema,
        startsAt: nullableDateSchema,
        endsAt: nullableDateSchema,
        resetRule: nullableTextSchema,
        scheduleKind: scheduleKindSchema.nullable().optional(),
        resetWeekday: z.number().int().min(1).max(7).nullable().optional(),
        timeZone: nullableTextSchema,
        modeKey: nullableTextSchema,
        recurrenceRule: recurrenceRuleSchema
      },
      annotations: { destructiveHint: false, openWorldHint: false }
    },
    async (item) => {
      try {
        return toolResult(commands.execute({ command: 'update_item', item }))
      } catch (error) {
        return toolError(error)
      }
    }
  )

  server.registerTool(
    'restore_gtask_item',
    {
      title: '恢复 Gtask 事项',
      description: '按事项 ID 从回收站恢复一条事项。',
      inputSchema: { id: z.string().min(1).max(100) },
      annotations: { destructiveHint: false, openWorldHint: false }
    },
    async ({ id }) => {
      try {
        return toolResult(commands.execute({ command: 'restore_item', id }))
      } catch (error) {
        return toolError(error)
      }
    }
  )

  server.registerTool(
    'archive_gtask_item',
    {
      title: '删除 Gtask 事项',
      description: '按事项 ID 软删除一条事项，可从回收站恢复。必须显式确认。',
      inputSchema: {
        id: z.string().min(1).max(100),
        confirm: z.boolean().describe('只有明确为 true 时才执行删除')
      },
      annotations: { destructiveHint: true, openWorldHint: false }
    },
    async ({ id, confirm }) => {
      try {
        return toolResult(commands.execute({ command: 'archive_item', id, confirm }))
      } catch (error) {
        return toolError(error)
      }
    }
  )

  server.registerTool(
    'archive_completed_gtask_section',
    {
      title: '删除版块已完成事项',
      description: '仅软删除指定游戏和指定版块中的已完成事项。必须显式确认。',
      inputSchema: {
        gameId: gameIdSchema,
        section: sectionSchema,
        confirm: z.boolean().describe('只有明确为 true 时才执行删除')
      },
      annotations: { destructiveHint: true, openWorldHint: false }
    },
    async ({ gameId, section, confirm }) => {
      try {
        return toolResult(
          commands.execute({ command: 'archive_completed_section', gameId, section, confirm })
        )
      } catch (error) {
        return toolError(error)
      }
    }
  )

  server.registerTool(
    'register_gtask_schedule_agent',
    {
      title: '登记 Codex 基准维护端',
      description: '登记或刷新具备联网搜索能力的本机 Codex 维护端心跳；维护端应至少每五分钟调用一次。',
      inputSchema: {
        agentId: z.string().min(1).max(100),
        name: z.string().min(1).max(100),
        webSearch: z.literal(true).describe('必须确认具备联网搜索能力'),
        protocolVersion: z.string().min(1).max(50).optional()
          .describe(`可选诊断版本；当前 Gtask MCP 契约为 ${GTASK_MCP_PROTOCOL_VERSION}`)
      },
      annotations: { destructiveHint: false, openWorldHint: true }
    },
    async ({ agentId, name, protocolVersion }) => {
      try {
        return toolResult({
          command: 'register_schedule_agent',
          protocolVersion: GTASK_MCP_PROTOCOL_VERSION,
          reportedProtocolVersion: protocolVersion ?? null,
          contractAuthority: 'tool_schema_and_job_contract',
          agent: database.registerAiScheduleAgent(agentId, name)
        })
      } catch (error) {
        return toolError(error)
      }
    }
  )

  server.registerTool(
    'queue_gtask_baseline_maintenance',
    {
      title: '创建基准表维护任务',
      description: '指定游戏和版块创建维护任务。直接维护传 agentId，在同一事务中创建并领取，避免后台抢单；不传 agentId 则仅排队给后台。检查 claimOutcome，只有 claimed/resumed 可写入。',
      inputSchema: {
        gameId: gameIdSchema,
        target: z.enum(['tasks', 'events', 'cycles', 'exploration', 'all']).default('all'),
        outputLocale: z.string().min(2).max(35).default('zh-CN'),
        userTimeZone: z.string().min(1).max(100).default('Asia/Shanghai'),
        agentId: z.string().min(1).max(100).optional(),
        model: z.enum(CODEX_WORKER_MODELS).optional(),
        reasoningEffort: z.enum(CODEX_REASONING_EFFORTS).optional()
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true }
    },
    async ({ gameId, target, outputLocale, userTimeZone, agentId, model, reasoningEffort }) => {
      try {
        if (agentId) {
          return toolResult({
            command: 'queue_baseline_maintenance',
            ...database.startAiScheduleJob(agentId, gameId, target,
              { outputLocale, userTimeZone }, new Date(),
              { model: model ?? 'inherit', reasoningEffort: reasoningEffort ?? 'inherit' })
          })
        }
        return toolResult({
          command: 'queue_baseline_maintenance',
          job: database.createAiScheduleJob(
            gameId as GameId,
            'public_schedule',
            new Date(),
            true,
            target,
            { outputLocale, userTimeZone }
          )
        })
      } catch (error) {
        return toolError(error)
      }
    }
  )

  server.registerTool(
    'claim_gtask_schedule_job',
    {
      title: '领取基准表维护任务',
      description: '按精确 jobId 领取或恢复维护任务。返回 claimOutcome 区分领取、恢复、他人执行、结束或不存在；空结果不表示核查成功。',
      inputSchema: {
        agentId: z.string().min(1).max(100),
        jobId: z.string().uuid(),
        model: z.enum(CODEX_WORKER_MODELS).optional(),
        reasoningEffort: z.enum(CODEX_REASONING_EFFORTS).optional()
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true }
    },
    async ({ agentId, jobId, model, reasoningEffort }) => {
      try {
        return toolResult({
          command: 'claim_schedule_job',
          ...database.claimAiScheduleJobResult(agentId, jobId, new Date(),
            model && reasoningEffort ? { model, reasoningEffort } : undefined)
        })
      } catch (error) {
        return toolError(error)
      }
    }
  )

  server.registerTool(
    'get_gtask_schedule_job',
    {
      title: '读取维护任务状态',
      description: '按精确 jobId 只读查询所有者、进度、终态、覆盖及审计是否完整。默认小摘要，不读取清单或个人数据；includeResearch 可读取已保存裁决。查询不会领取、续租或重新排队。',
      inputSchema: {
        jobId: z.string().uuid(),
        includeResearch: z.boolean().default(false)
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
    },
    async ({ jobId, includeResearch }) => {
      try {
        const job = database.getAiScheduleJobSummary(jobId, includeResearch)
        return toolResult({
          command: 'get_schedule_job', job, currentStatus: job?.status ?? 'not_found'
        })
      } catch (error) {
        return toolError(error)
      }
    }
  )

  server.registerTool(
    'update_gtask_schedule_job_progress',
    {
      title: '更新公开资料同步进度',
      description: '记录阶段、数量及公開研究裁决；重开已解决结论须有新证据，或 correctionReason 说明旧解读错误/用户纠正。默认返回小摘要，compact=false 返回完整契约。Gtask 不直接展示 message。',
      inputSchema: {
        agentId: z.string().min(1).max(100),
        jobId: z.string().uuid(),
        phase: syncProgressPhaseSchema,
        message: z.string().min(1).max(200),
        current: z.number().int().min(0).nullable().optional(),
        total: z.number().int().min(1).nullable().optional(),
        researchDecisions: z.array(researchDecisionSchema).max(200).optional(),
        compact: z.boolean().default(true)
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true }
    },
    async ({ agentId, jobId, phase, message, current, total, researchDecisions, compact }) => {
      try {
        const updated = database.updateAiScheduleJobProgress(
          jobId, agentId, phase, message, current ?? null, total ?? null,
          new Date(), researchDecisions as AiScheduleResearchDecision[] | undefined
        )
        return toolResult({
          command: 'update_schedule_job_progress',
          job: compact ? database.getAiScheduleJobSummary(jobId) : updated
        })
      } catch (error) {
        return toolError(error)
      }
    }
  )

  server.registerTool(
    'register_gtask_activity_tag',
    {
      title: '注册新的活动标签',
      description: '仅在现有 activityTagCatalog 无法准确描述一种新玩法时使用。注册可复用的 custom.* 稳定标签 ID 后，再在当前任务提交中引用该 ID。',
      inputSchema: {
        agentId: z.string().min(1).max(100),
        jobId: z.string().uuid(),
        id: z.string().regex(/^custom\.[a-z0-9]+(?:-[a-z0-9]+)*$/).max(80),
        dimension: z.enum(ACTIVITY_TAG_DIMENSIONS),
        labels: z.record(z.string().min(2).max(35), z.string().min(1).max(40)),
        description: z.string().min(4).max(300),
        aliases: z.array(z.string().min(1).max(40)).max(20).default([]),
        sourceUrl: httpUrlSchema,
        evidence: z.array(z.object({
          url: httpUrlSchema,
          note: z.string().min(1).max(500)
        }).strict()).min(1).max(20)
      },
      annotations: { destructiveHint: false, openWorldHint: true }
    },
    async ({ agentId, jobId, id, dimension, labels, description, aliases, sourceUrl, evidence }) => {
      try {
        return toolResult({
          command: 'register_activity_tag',
          taxonomyVersion: ACTIVITY_TAG_TAXONOMY_VERSION,
          tag: database.registerActivityTagForJob({
            jobId,
            agentId,
            id,
            dimension,
            labels,
            description,
            aliases,
            sourceUrl,
            evidence
          })
        })
      } catch (error) {
        return toolError(error)
      }
    }
  )

  server.registerTool(
    'apply_gtask_public_schedule',
    {
      title: '提交已验证的公开资料',
      description: '按已领取 job.contract 提交 Codex 核验后的当前版本时间、活动、周期排期或地图目录；已有事项可引用 job.sourceObservations 校时，缺失或冲突字段再使用公开来源。也可把确认错误、重复或失效的同步项移入回收站。',
      inputSchema: {
        agentId: z.string().min(1).max(100),
        jobId: z.string().uuid(),
        contentLocale: z.string().min(2).max(35)
          .describe('必须等于 job.contract.requestContext.outputLocale'),
        retrievedAt: isoDateSchema.describe('本次资料检索完成的绝对时间'),
        versionWindow: z.object({
          periodKey: z.string().min(1).max(200),
          startsAt: isoDateSchema,
          endsAt: isoDateSchema,
          timeZone: z.string().min(1).max(200),
          sourceUrl: httpUrlSchema,
          confidence: z.number().min(0).max(1)
        }).strict().optional()
          .describe('仅版本校时使用的游戏级窗口；不是清单事项'),
        items: z.array(publicScheduleItemSchema).max(200)
          .describe('结构化事项；字段要求以领取任务的 contract 为准'),
        activityTagUpdates: z.array(z.object({
          itemId: z.string().min(1).max(100),
          title: z.string().min(1).max(100),
          activityTags: z.array(activityTagIdSchema)
            .min(MIN_AI_ACTIVITY_TAGS).max(MAX_AI_ACTIVITY_TAGS)
            .describe('只提交资料明确支持的稳定 ID；无需覆盖全部待补目标'),
          sourceUrl: httpUrlSchema,
          confidence: z.number().min(0).max(1),
          unresolvedReason: z.string().max(500).nullable().optional()
        }).strict()).max(100).optional(),
        archiveItems: z.array(z.object({
          itemId: z.string().min(1).max(100),
          reason: z.string().min(1).max(500)
        }).strict()).max(100).optional(),
        verifiedEmptyTargets: z.array(z.literal('events')).max(1).optional(),
        verifiedUnchangedTargets: z.array(z.enum([
          'tasks', 'events', 'cycles', 'exploration'
        ])).max(4).optional()
          .describe('完成目标版块全范围核查且与当前基准没有差异时填写；不能与该版块增删改同时使用'),
        evidence: z.array(z.union([
          webEvidenceSchema,
          firstPartyObservationEvidenceSchema
        ])).min(1).max(100)
          .describe('覆盖本次提交核心事实的网页证据或 job.sourceObservations 引用')
      },
      annotations: { destructiveHint: false, openWorldHint: true }
    },
    async ({
      agentId,
      jobId,
      contentLocale,
      retrievedAt,
      versionWindow,
      items,
      activityTagUpdates,
      archiveItems,
      verifiedEmptyTargets,
      verifiedUnchangedTargets,
      evidence
    }) => {
      try {
        const claimedJob = database.getAiScheduleJobById(jobId)
        const observationIds = new Set(claimedJob.sourceObservations.map(
          (observation) => observation.observationId
        ))
        const evidencedObservationIds = new Set(evidence.flatMap((entry) =>
          entry.kind === 'first_party_observation' ? [entry.observationId] : []
        ))
        for (const item of items) {
          if (!item.sourceObservationId) continue
          if (!observationIds.has(item.sourceObservationId)) {
            throw new Error('事项引用的第一方档期观察不属于当前任务')
          }
          if (!evidencedObservationIds.has(item.sourceObservationId)) {
            throw new Error('事项引用的第一方档期观察必须同时列入 evidence')
          }
        }
        for (const entry of evidence) {
          if (entry.kind === 'first_party_observation' &&
            !observationIds.has(entry.observationId)) {
            throw new Error('证据引用的第一方档期观察不属于当前任务')
          }
        }
        if (
          items.length === 0 &&
          (activityTagUpdates?.length ?? 0) === 0 &&
          (archiveItems?.length ?? 0) === 0 &&
          (verifiedEmptyTargets?.length ?? 0) === 0 &&
          (verifiedUnchangedTargets?.length ?? 0) === 0 &&
          claimedJob.activityTagTargets.length === 0
          && !versionWindow
        ) {
          throw new Error('公开数据提交没有包含可处理的清单结果')
        }
        const normalizedItems: CodexScheduleItem[] = items.map(({
          confidence: _confidence,
          titleSourceUrl: _titleSourceUrl,
          ...item
        }) => item)
        const normalizedEvidence = evidence.map((entry) => {
          if (entry.kind === 'first_party_observation') return entry
          const { language, ...webEntry } = entry
          return {
            ...webEntry,
            kind: 'web',
            note: [entry.note, `页面语言：${language}`].filter(Boolean).join('；')
          }
        })
        const result = database.applyAiScheduleJob(
          jobId,
          agentId,
          normalizedItems,
          { retrievedAt, evidence: normalizedEvidence },
          new Date(),
          (activityTagUpdates ?? []) as ActivityTagUpdate[],
          verifiedEmptyTargets ?? [],
          (archiveItems ?? []) as CodexArchiveDecision[],
          contentLocale,
          versionWindow as CodexVersionWindow | undefined,
          verifiedUnchangedTargets ?? []
        )
        return toolResult({ command: 'apply_public_schedule', ...result })
      } catch (error) {
        return toolError(error)
      }
    }
  )

  server.registerTool(
    'fail_gtask_schedule_job',
    {
      title: '报告公开资料检索失败',
      description: 'Codex 穷尽有用检索后结束已领取任务；不撤销此前已经安全保存的版块结果。',
      inputSchema: {
        agentId: z.string().min(1).max(100),
        jobId: z.string().uuid(),
        message: z.string().min(1).max(500)
      },
      annotations: { destructiveHint: false, openWorldHint: true }
    },
    async ({ agentId, jobId, message }) => {
      try {
        return toolResult({
          command: 'fail_schedule_job',
          job: database.failAiScheduleJob(jobId, agentId, message)
        })
      } catch (error) {
        return toolError(error)
      }
    }
  )

  const checkIn = options.checkIn
  if (checkIn) {
    for (const mode of ['status', 'check-in'] as const) {
      const query = mode === 'status'
      server.registerTool(query ? 'get_checkin_status' : 'check_in', {
        title: query ? '查询今日游戏签到' : '领取今日游戏签到奖励',
        description: (query
          ? '只查询游戏道具签到状态，不提交签到。'
          : '仅在用户授权游戏签到时使用。先查后签，不补签，不执行社区任务。未确认时只查询，遇到验证停止。') +
          '需要在 Gtask 开启本机调用。省略游戏时处理所有已勾选游戏，逐项查看 results。',
        inputSchema: z.object({ gameId: gameIdSchema.optional() }).strict(),
        annotations: { readOnlyHint: query, destructiveHint: false, openWorldHint: true }
      }, async ({ gameId }) => {
        try {
          const report = await checkIn(mode, gameId)
          return toolResult({
            ...report,
            results: report.results.map(item => ({ ...item, message: CHECK_IN_MESSAGES[item.status] }))
          })
        } catch (error) {
          return toolError(error instanceof CheckInCommandError ? error : new Error('无法执行签到请求'))
        }
      })
    }
  }

  if (options.backupDirectory) {
    server.registerResource(
      'gtask-backups',
      'gtask://backups',
      {
        title: 'Gtask 本地备份',
        description: '最近的每日、手动和数据库升级前备份元数据；不包含登录凭据。',
        mimeType: 'application/json'
      },
      async () => ({
        contents: [
          {
            uri: 'gtask://backups',
            mimeType: 'application/json',
            text: JSON.stringify({ backups: listBackups(options.backupDirectory!) }, null, 2)
          }
        ]
      })
    )
  }

  return server
}
