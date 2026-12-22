import type {
  PublicSyncContract,
  SyncRequestContext,
  SyncSectionContract,
  SyncTarget
} from '../../shared/contracts'
import { BASELINE_MAINTENANCE_POLICY } from '../ai/baseline-maintenance-policy'
import {
  MAX_AI_ACTIVITY_TAGS,
  MIN_AI_ACTIVITY_TAGS,
  serializeActivityTagCatalog
} from '../activity-tags'

const DEFAULT_REQUEST_CONTEXT: SyncRequestContext = {
  outputLocale: 'zh-CN',
  userTimeZone: 'Asia/Shanghai'
}

function activityTagSemantics(outputLocale: string): string {
  return `activityTagCatalog 是可用词汇表，标签语义由 Agent 按 ${outputLocale} 自主选择。提交 ${MIN_AI_ACTIVITY_TAGS} 至 ${MAX_AI_ACTIVITY_TAGS} 个不重复的已注册稳定 ID；软件不评定标签等级或玩法质量。活动事实已确认但玩法描述尚未明确时可用 unknown，不因此搁置活动；明确的新玩法可注册 custom.* ID。标签用于描述玩法，不用版块或数据来源凑数。`
}

const tasksContract: SyncSectionContract = {
  target: 'tasks',
  purpose: '校准当前游戏版本窗口，供游戏导航显示版本剩余时间。',
  inventoryScope:
    '当前正在运行的正式游戏版本及其全服版本结束时刻。优先采用官方已经确认的下次版本维护时刻；官方尚未公布精确时刻时，允许用当前版本官方开始时间、已公布的后续排期与既往稳定版更节奏交叉核验出可靠预计。版本阶段、卡池阶段和单个活动窗口不属于版本窗口。',
  itemShapes: [],
  completionCriteria: [
    '先核对当前持久版本窗口；只有 periodKey、起止时间、时区、来源或置信度实际变化时才通过 versionWindow 校正，未变化时用 verifiedUnchangedTargets 标记 tasks，且 items 保持为空。版本时间不是清单事项。',
    '提交 versionWindow 时必须包含 startsAt、endsAt、periodKey、timeZone、sourceUrl 和 confidence；不得为了表示“已核查”而重复写入相同窗口。',
    '时间覆盖当前正在运行的正式版本，而不是已经结束或尚未开始的其他版本。',
    '正例是官方版本更新公告、版本专题或能够证明整个版本起止时间的排期资料；反例是下半卡池开始时间、单个活动结束时间、维护补偿领取期限和前瞻直播时间。',
    '官方已公布精确版更时刻时必须采用官方值，并在 evidence 中保留直接来源。',
    '常规版本周期未变时沿用已发布的规则，不例行重写 versionWindow。Agent 可把已确认的版更日期与该游戏适用服务器、时区的稳定停服时刻组合为版本结束基准；缺单独日期时复用已发布周期与锚点。以 timeBasis=nominal_maintenance 和 evidence.note 记录依据，不能仅因下一版精确维护公告未发布而保留空值。',
    '官方尚未公布精确版更时刻时，不得仅因此结束为失败；应交叉核验当前版本官方开始时间、官方已公布的后续内容排期、相邻版本维护记录或可靠排期资料，给出最可信的暂定 endsAt，并用较低 confidence 且在 evidence.note 中明确说明“暂定”及推算依据。',
    '暂定时间不是任意猜测：不能直接拿卡池、单个活动或奖励期限充当版本结束时间；证据互相冲突且无法形成可信结论时才允许失败。',
    '后续官方公告出现延期、提前更新或精确维护时刻时，必须以同一 periodKey 重新提交并覆盖暂定时间；来源时区不明时先核验服务器时区。'
  ]
}

const eventsContract: SyncSectionContract = {
  target: 'events',
  purpose: '建立当前有效及官方已公布即将开始的限时活动清单和倒计时。',
  inventoryScope:
    '全部正在进行的限时活动，以及官方已经公布的即将开始限时活动。这里的“活动”是面向玩家、具有独立官方活动名称和整体参与窗口的活动容器，包括限时签到、战斗、剧情、经营或小游戏活动；不是活动内部的单个阶段、关卡、任务或奖励节点。',
  itemShapes: [{
    name: '限时活动',
    categories: ['limited_event'],
    requiredFields: [
      'remoteKey',
      'category',
      'title',
      'startsAt+endsAt|deadlineReview',
      'activityTags',
      'titleSourceUrl|sourceObservationId',
      'sourceUrl|sourceObservationId',
      'confidence'
    ],
    conditionalFields: [{
      field: 'timeZone',
      when: '来源使用本地时间或服务器时间而不是绝对时间戳时',
      meaning: '来源所采用的服务器时区；startsAt 和 endsAt 仍须换算成带偏移量的绝对时间。'
    }, {
      field: 'availability',
      when: '存在分阶段开放或跨日参与限制',
      meaning: 'fullyOpenAt 表示最后一次时间解锁，participation 表示无法一次完成的参与要求。'
    }],
    forbiddenFields: ['completed', 'progressPercent', 'recurrenceRule']
  }],
  completionCriteria: [
    '先完成活动目录枚举，并与全部 matchCandidates 做逐项差异比较，不能只搜索到少数热门活动就结束。',
    '只提交新增、确需修正或确认失效的活动；未变化的既有活动不重复回写。整个版块没有差异时提交空 items，并用 verifiedUnchangedTargets 标记 events。',
    '先检查 sourceObservations。若第一方观察已完整支持既有活动的时间校正且没有冲突，可直接引用 sourceObservationId；新增活动、名称变化、玩法标签或观察缺失的字段再查公开资料。',
    '限时活动正例：独立的限时签到、玩法或剧情活动。确认开放后本轮收录。同半场稍后开放且时间明确的活动也可收录。',
    '限时活动反例：活动内部的每日阶段、单个关卡、剧情任务、活动商店、奖励档位、版本前瞻、维护公告、兑换码和角色或武器卡池；这些不能作为新的活动清单项。',
    '同一活动的预告页、规则页、玩法页和奖励页只是同一活动的不同资料，不得分别建项；标题应使用活动容器的官方本地化总名称。',
    '官方明确活动在版本期间持续开放或随版本结束时，Agent 采用对应游戏、服务器和时区的版本结束基准填写 endsAt；可结合官方日期与稳定停服时刻，或复用已发布的版本周期和锚点，记录 nominal_maintenance 及依据。下一版精确维护公告尚未发布本身不构成 deadlineReview 缺口；后续官方例外覆盖同一活动。不能把每日重置、卡池截止或另一游戏的时刻当作该基准。',
    '按当前半场收录尚未开始且起止时间可靠的活动，跨半场仍开放的活动继续保留。已确认开放的限时活动先入库。',
    '核对最后一次开放和能否补做。分段活动提供 availability.fullyOpenAt（带时区时刻、国服日期或时间待定的 phased）。每日机会不补用 participation=daily，累计登录或需多日用 multi_day。两者独立，保留已核实字段，缺证不猜。',
    '缺准确截止时，根据规则、公告日期和已核实档期暂定 endsAt，记录估算依据并安排到期前复查。确认已开放但没有可用估算时，使用 deadlineReview；只有开放观察时可用观察时点确保活动可见并注明依据。沿原稳定键校准，确认后结束补查。',
    `玩法标签是活动必填字段。提交 ${MIN_AI_ACTIVITY_TAGS} 至 ${MAX_AI_ACTIVITY_TAGS} 个符合 requestContext.outputLocale 的准确标签；不能同义重复、用泛化词凑数或为了覆盖词表而硬贴。`,
    '由 Agent 根据现有可靠资料判断玩法标签。活动已确认可收录而玩法尚未明确时可提交 unknown。现有标签目录无法表达已确认的新玩法时可注册 custom.* 标签。',
    '同一活动只能保留一个语义记录；名称或标点不同但实际相同时使用 matchItemId。',
    '活动容器与内部阶段、不同页面是否同一事项由 Agent 结合资料裁决；确有疑问时补查，不要求固定数量的来源。'
  ]
}

const cyclesContract: SyncSectionContract = {
  target: 'cycles',
  purpose: '仅核验主要周期挑战的模式定义、重置规则或锚点是否发生官方变化。',
  inventoryScope:
    'matchCandidates 是应用当前稳定周期模式基准。核对官方是否新增、移除或改名主要常驻终局模式，是否变更重置规则、时间锚点或某一期排期。普通换期由应用自动计算。',
  itemShapes: [
    {
      name: '周期挑战',
      categories: ['endgame'],
      requiredFields: [
        'remoteKey',
        'category',
        'title',
        'modeKey',
        'periodKey',
        'startsAt',
        'endsAt',
        'titleSourceUrl|sourceObservationId',
        'sourceUrl|sourceObservationId',
        'confidence'
      ],
      conditionalFields: [{
        field: 'timeZone',
        when: '来源使用服务器本地时间时',
        meaning: '来源服务器时区；提交的起止时间仍须是绝对时间。'
      }, {
        field: 'weeklyRewards',
        when: '按周重置的独立抽卡奖励线',
        meaning: '填 true。本周有有效参与记录即完成，缺少可靠记录时可手动勾选。'
      }],
      forbiddenFields: ['completed', 'progressPercent', 'activityTags', 'recurrenceRule']
    }
  ],
  completionCriteria: [
    '独立常驻挑战或共用积分每周重置且直接提供抽卡资源时，按奖励线收录一行，标记 weeklyRewards=true。排除日常、通行证、周本材料、商店和每周体力额度。按官方时区和锚点发布规则。本周有有效参与记录即完成。',
    '没有新增模式、模式调整或官方排期规则变化时，提交空 items 并用 verifiedUnchangedTargets 标记 cycles；不得为了表示“已核查”而重写本期或下期窗口。',
    '先检查 sourceObservations。第一方挑战接口给出的起止时间可直接用于校正同一 modeKey 的既有模式；模式新增、改名、规则变化或观察冲突时再查公开资料。',
    '模式正例：原神“深境螺旋”“幻想真境剧诗”、星铁“混沌回忆”“虚构叙事”“末日幻影”、绝区零“式舆防卫战”“危局强袭战”等具有独立入口和重复周期的主要挑战。',
    '模式反例：某一层、节点、关卡、难度、当期增益、敌人阵容、奖励档位、每周首领、体力副本或限时活动挑战；这些不能作为新的周期模式。',
    '每种周期挑战跨所有期次永久复用同一个 modeKey 和 remoteKey；periodKey、startsAt、endsAt 只描述该稳定行当前自动计算到的期次，绝不能把日期或期号拼入 remoteKey 新建第二张卡。',
    '官方改期或锚点校准才提交 startsAt/endsAt。已确认开始的改期在本轮提交完整窗口，精确截止待核时采用有依据的暂定截止，并安排到期前补校。起止字段描述挑战开放与结算，奖励领取时间和内部阶段分别核对。',
    '无法确认某内容是独立周期模式还是模式内部阶段时，必须交叉核验官方玩法入口、周期说明和可靠社区资料；仍无法确认则不得猜测或提交。',
    '深渊类事项由应用内置的模式规则自动换期；普通新一期不是新记录，也不通过热更新逐期下发。'
  ]
}

const explorationContract: SyncSectionContract = {
  target: 'exploration',
  purpose: '以应用提供的已核验地图基准目录为基础，只核验新版本带来的增量、改名与归属修正，供个人数据随后按稳定来源 ID 合并探索度。',
  inventoryScope:
    'matchCandidates 是应用当前完整的已核验基准目录。联网确认基准核验后新正式开放但尚未列出的一级主地区及二级地区，并检查可靠资料明确指出的改名或归属修正；不要重新提交未变化的既有目录。地图只有 region 与 subregion 两层。',
  itemShapes: [{
    name: '地图目录节点',
    categories: ['exploration'],
    requiredFields: [
      'remoteKey',
      'category',
      'title',
      'mapNodeKind',
      'titleSourceUrl',
      'sourceUrl',
      'confidence'
    ],
    conditionalFields: [
      {
        field: 'parentRemoteKey',
        when: 'mapNodeKind 为 subregion 时',
        meaning: '必填，且必须指向本次目录中唯一的一级主地区 region。'
      },
      {
        field: 'parentTitle',
        when: 'mapNodeKind 为 subregion 时',
        meaning: '仅为显示回退；身份与层级以 remoteKey 为准。'
      }
    ],
    forbiddenFields: [
      'completed',
      'progressPercent',
      'startsAt',
      'endsAt',
      'activityTags',
      'recurrenceRule'
    ]
  }],
  completionCriteria: [
    '先把 matchCandidates 视为已核验基准，按当前正式版本检查是否存在缺失的新增地区、官方改名或父级归属修正；没有变化时提交空 items 并用 verifiedUnchangedTargets 标记 exploration。',
    '只提交新增或确需修正的目录节点，不重复回写未变化节点；同一地点只能出现一次。',
    'region 只表示顶层主地区，例如原神“璃月”“稻妻”、星铁“匹诺康尼”、鸣潮“瑝珑”“黑海岸”“黎那汐塔”。',
    'subregion 表示归属于某个一级主地区的具体地区，例如原神“层岩巨渊·地下矿区”归于“璃月”，鸣潮“云陵谷”“今州城”归于“瑝珑”。',
    '地下区域、特殊入口或箱庭区域也只作为 subregion，并必须给出唯一 parentRemoteKey；不得复制为根节点。',
    'region 不得包含 parentRemoteKey；subregion 必须包含 parentRemoteKey，且父级必须为 region。禁止第三层、通用世界根节点和无父级子地区。',
    '无法确认某地点的一级归属时，继续用官方地图导航、官方社区战绩目录及可靠资料交叉核验；仍无法确认则不得猜测、不得提交。',
    '若 matchCandidates 中已有经核验属于普通二级区域的同步项，应在提交正确目录时通过 archiveItems 移入回收站；不得删除手动项目。',
    '公开资料只建立目录，应用机械初始化为 0%；探索度仅由个人数据或用户更新。'
  ]
}

const sectionContracts: Record<Exclude<SyncTarget, 'all'>, SyncSectionContract> = {
  tasks: tasksContract,
  events: eventsContract,
  cycles: cyclesContract,
  exploration: explorationContract
}

export function getPublicSyncContract(
  target: SyncTarget,
  requestContext: SyncRequestContext = DEFAULT_REQUEST_CONTEXT,
  sectionTargets?: Exclude<SyncTarget, 'all'>[]
): PublicSyncContract {
  return {
    maintenancePolicy: BASELINE_MAINTENANCE_POLICY,
    schemaVersion: 19,
    jobKind: 'public_catalog',
    authority: 'interface_contract',
    decisionAuthority: 'codex',
    executorPolicy: 'mechanical_validation_only',
    allowedMutations: ['create', 'update', 'archive'],
    target,
    requestContext,
    workflow: [
      'inventory',
      'inspect_first_party_observations',
      'research_missing_or_conflicting_fields',
      'verify',
      'match_existing',
      'submit'
    ],
    commonRequiredItemFields: [
      'remoteKey',
      'category',
      'title',
      'titleSourceUrl',
      'sourceUrl',
      'confidence'
    ],
    submissionRequiredFields: [
      'agentId',
      'jobId',
      'contentLocale',
      'retrievedAt',
      ...(target === 'tasks'
        ? ['versionWindow|verifiedUnchangedTargets']
        : target === 'all'
          ? ['items', 'versionWindow|verifiedUnchangedTargets']
          : ['items']),
      'evidence'
    ],
    fieldSemantics: {
      matchItemId: '与 matchCandidates 中现有事项语义相同时使用其 itemId；真正新增时省略。',
      currentVersionWindow: 'tasks 或 all 任务领取结果中的当前持久版本基准；先逐字段比较，只有实际变化才提交 versionWindow。',
      sourceObservations: '个人接口同步时留下的脱敏官方档期观察，只含公开结构可用的名称与起止时间，不含账号、完成状态、分数、探索度或凭据。仅返回与当前基准存在差异的观察。',
      sourceObservationId: '当已有事项只需按 sourceObservations 校准其明确支持的时间字段时引用 observationId；引用后不得提交观察未提供的事实。新增、改名、玩法标签或冲突字段仍需直接公开来源。',
      sourcePriority: '先比较 sourceObservations 与当前基准。观察字段完整且无冲突时可直接作为第一方证据；只有字段缺失、语义不足或来源互相冲突时，才联网补查对应字段。',
      catalogBaseline: 'matchCandidates 与当前持久版本窗口共同构成应用已维护的版块基准。必须先核查目标版块的完整范围，再只提交相对基准的新增、删除或字段修正；未变化的记录不得重复回写。',
      remoteKey: '同一逻辑事项稳定、可重复同步的机器身份；周期挑战跨所有期次永久复用模式级 remoteKey，禁止拼接日期、期号或 periodKey。',
      category: 'Codex 根据资料语义选择最终版块分类；页面或接口的栏目名只是证据，不能代替活动容器、周期模式或地图层级的实际语义判断。',
      title: `由 ${requestContext.outputLocale} 官方本地化资料确认的游戏内名称，不自行翻译。`,
      activityTags: activityTagSemantics(requestContext.outputLocale),
      startsAt: '活动、周期或当前游戏版本开始的排期基准，ISO-8601 且包含 Z 或明确 UTC 偏移量。官方维护推导的 nominal 开始须按 maintenancePolicy 记录依据，不能冒充实测开放。',
      endsAt: '活动、周期或当前游戏版本结束的绝对时刻，ISO-8601 且包含 Z 或明确 UTC 偏移量。Agent 可按 tasks 契约给出可靠暂定值作为版本结束基准；官方明确随版本结束的活动可采用同一基准，记录 nominal_maintenance 及依据。无版本关联或其他可靠规则时不得任意推算。',
      periodKey: '版本或周期实例身份；同一期稳定，不同周期不能复用。周期挑战的标题、副标题或期数变化通常属于 periodKey，而不是新的 modeKey。',
      modeKey: '跨周期稳定的玩法模式身份；单层、节点、阶段、难度、增益或奖励档位不能拥有独立 modeKey。',
      mapNodeKind:
        '地图只有 region 与 subregion。region 是一级主地区且 parentRemoteKey 必须为空；subregion 是二级地区且 parentRemoteKey 必须指向唯一 region。不得提交第三种节点或第三层。个人接口层级只是观测证据，不能单独覆盖规范目录。',
      titleSourceUrl: `能够核验 ${requestContext.outputLocale} 官方本地化名称的直接页面。`,
      sourceUrl: '能够核验该事项核心事实的直接 HTTP(S) 来源。',
      confidence: 'Codex 对该条结构化结果的 0 到 1 置信度；采用暂定版本结束基准的版本或活动，其置信度低于官方精确公告。',
      versionWindow: '游戏级版本窗口，不是清单事项。只在 tasks 实际变化时提交；包含当前正式版本的 startsAt、endsAt、periodKey、timeZone、sourceUrl 和 confidence。',
      verifiedUnchangedTargets: '完成目标版块全范围核查且与当前基准没有任何差异时，提交对应 target；它表示“已核查但无需写入”，不能与该版块的新增、更新、归档或 versionWindow 同时提交。',
      evidence: '本次提交的直接证据；可引用 sourceObservations，或提供 HTTP(S) 页面。只在字段缺失或冲突时要求额外公开来源。'
    },
    activityTagCatalog: serializeActivityTagCatalog(requestContext.outputLocale),
    sections: target === 'all'
      ? (sectionTargets ?? ['tasks', 'events', 'cycles']).map((sectionTarget) =>
          sectionContracts[sectionTarget]
        )
      : [sectionContracts[target]]
  }
}
