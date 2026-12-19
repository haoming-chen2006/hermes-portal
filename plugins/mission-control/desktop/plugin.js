// Projects (plugin id mission-control) — the Webapp home for Hermes projects: a manager chat, a crew, teams.
//
// A front end over infrastructure Hermes already runs: teams are Kanban Swarm graphs (root
// blackboard → parallel workers → verifier → synthesizer), the team thread is the root card's
// comments, workers are profiles, preloaded skills are `skills.auto_load`. The backend half is
// ../dashboard/plugin_api.py, reached through ctx.rest (/api/plugins/mission-control/*).
//
// Plain ESM loaded uncompiled by the Webapp (no JSX); styles are injected once because disk
// plugins are not scanned by the app's Tailwind build.

import {
  atom,
  Blobatar,
  Button,
  Checkbox,
  coarseElapsed,
  Codicon,
  ConfirmDialog,
  CopyButton,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  ErrorState,
  GlyphSpinner,
  host,
  Input,
  isSubmitEnter,
  Loader,
  MessageTextContent,
  PALETTE_AREA,
  Popover,
  PopoverContent,
  PopoverTrigger,
  randomUuid,
  ROUTES_AREA,
  SearchField,
  SegmentedControl,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SIDEBAR_NAV_AREA,
  SIDEBAR_NAV_PREFS_AREA,
  Skeleton,
  STATUSBAR_AREAS,
  Switch,
  Textarea,
  Tip,
  useMutation,
  useQuery,
  useQueryClient,
  useI18n,
  useValue
} from '@hermes/plugin-sdk'
import { createElement as h, Fragment, useEffect, useMemo, useRef, useState } from 'react'

// ---------------------------------------------------------------- i18n
// English source strings are the keys. Missing entries fall back to English.
const ZH = {
  'Projects is not loaded': '项目插件尚未加载',
  'just now': '刚刚',
  'Up late': '夜深了',
  'Good morning': '早上好',
  'Good afternoon': '下午好',
  'Good evening': '晚上好',
  'inherits default': '继承默认',
  'Find a skill…': '查找技能…',
  ' Loading skills…': ' 正在加载技能…',
  'No skills match.': '没有匹配的技能。',
  'Team launched — workers are picking it up.': '团队已启动，成员正在接手。',
  'Team goal': '团队目标',
  'What should your team get done?': '想让团队完成什么？',
  'Onboard a worker first, then give the team a goal…': '先添加一名成员，再给团队一个目标…',
  'Crew': '团队成员',
  'Verifier and synthesizer': '验证员和汇总员',
  'Who closes the loop': '谁来收尾',
  'Workers run in parallel. The verifier gates their output, then the synthesizer writes the deliverable.': '成员并行工作。验证员把关他们的产出，再由汇总员写出交付成果。',
  'Verifier': '验证员',
  'Synthesizer': '汇总员',
  'Load these skills on every worker card of this team. Workers can already reach every skill on demand.': '为这个团队的每个成员任务预载这些技能。所有技能本来就可以按需调用。',
  'Skills': '技能',
  'Auto-plan': '自动规划',
  'Sub-goals': '子目标',
  'Have Hermes draft a sub-goal for each worker': '让 Hermes 为每位成员起草子目标',
  'Draft sub-goals with Hermes': '用 Hermes 起草子目标',
  'Planning…': '规划中…',
  'Draft': '起草',
  'Planning and launching…': '正在规划并启动…',
  'Launch team (Enter)': '启动团队 (Enter)',
  'Launch team': '启动团队',
  'Hermes is splitting the goal across the crew…': 'Hermes 正在把目标拆分给各成员…',
  'Creating the team…': '正在创建团队…',
  'Always-on': '常驻服务器',
  'tailscale CLI unavailable': 'Tailscale CLI 不可用',
  'this page': '当前页面',
  'offline on tailnet': '在 tailnet 上离线',
  'unreachable': '无法连接',
  'Open cloud board': '打开云端看板',
  'Open Mac board': '打开 Mac 看板',
  'Idle · ready for work': '空闲 · 随时待命',
  'No workers yet — onboard one to get started.': '还没有成员，先添加一名吧。',
  'Teams live': '进行中的团队',
  'Workers busy': '忙碌成员',
  'Delivered · 24h': '24 小时内交付',
  'Need attention': '需要处理',
  'Teams': '团队',
  'New workspace': '新建工作区',
  'All': '全部',
  'In flight': '进行中',
  'Delivered': '已交付',
  'No teams on this board yet': '这个看板上还没有团队',
  'Nothing here': '这里什么都没有',
  'Give the crew a goal above — it shows up here live.': '在上方给团队一个目标，进展会实时显示在这里。',
  'Workers': '成员',
  'Manage': '管理',
  'No workers': '没有成员',
  'Onboard a worker': '添加成员',
  'unassigned': '未分配',
  'Blocked — open for details': '受阻，点开查看详情',
  'Waiting on upstream': '等待上游完成',
  'Message': '发消息',
  'Handoff': '交接',
  'Structured result': '结构化结果',
  'Error': '错误',
  'Brief': '任务说明',
  'Artifacts': '产物',
  'Raw worker log': '成员原始日志',
  'Show worker log': '显示成员日志',
  '(empty)': '（空）',
  'No log yet — the card has not been picked up.': '还没有日志，任务尚未被接手。',
  'Deliverable': '交付成果',
  'Copy': '复制',
  'set up the team': '组建了团队',
  'posted': '发布了',
  'Show handoff': '查看交接内容',
  'You': '你',
  'Team thread': '团队讨论',
  'Workers post findings to the root card; verifier and synthesizer read it. Messages you send land on the same card.': '成员把发现发布到根任务，验证员和汇总员会读取。你发送的消息也会落在同一个任务上。',
  'Quiet so far': '暂时还没有动静',
  'Workers post their findings here as they go.': '成员会边做边把发现发布在这里。',
  'Recipient': '收件人',
  'Whole team': '整个团队',
  'Message the team': '给团队发消息',
  'Message the whole team…': '给整个团队发消息…',
  'Send': '发送',
  'Projects': '项目',
  'Could not load this team': '无法加载这个团队',
  'Open in Kanban': '在 Kanban 中打开',
  'Enable Kanban for deep detail': '启用 Kanban 查看更多细节',
  'Name': '名称',
  'Clone setup from': '复制配置自',
  'Lowercase letters, digits, - and _ only.': '只能使用小写字母、数字、- 和 _。',
  'Role': '职责',
  'Handles email: triages the inbox and drafts replies in my voice.': '负责邮件：整理收件箱，并用我的口吻起草回复。',
  'Standing instructions (optional)': '长期指令（可选）',
  'Never send email without asking. Keep drafts under 120 words.': '未经询问不要发送邮件。草稿控制在 120 词以内。',
  'Every skill stays available on demand. Preloaded ones are injected into every turn — pick the few this worker lives in.': '所有技能都可按需调用。预载的技能会注入每一轮对话，只选这名成员最常用的几个。',
  'Cancel': '取消',
  'Onboarding…': '添加中…',
  'Onboard': '添加',
  'Could not list skills': '无法列出技能',
  'Close': '关闭',
  'Saving…': '保存中…',
  'Save preload': '保存预载',
  'No role description yet.': '还没有职责描述。',
  'Reads and writes the shared Hermes memory': '读写共享的 Hermes 记忆',
  'Memory': '记忆',
  'Uses your Google token (Gmail, Docs, Calendar)': '使用你的 Google 令牌（Gmail、Docs、Calendar）',
  'Preloaded': '已预载',
  'Offboard': '移除',
  'Each worker is a Hermes profile with the full skill library, shared memory and your Google access. Teams pull from this roster.': '每名成员都是一个 Hermes 配置，拥有完整技能库、共享记忆和你的 Google 访问权限。团队从这份名单中选人。',
  'Onboard worker': '添加成员',
  'No workers yet': '还没有成员',
  'Onboard one to start spawning teams.': '添加一名成员后就可以组建团队。',
  'Offboarding…': '移除中…',
  'Workspace': '工作区',
  'New workspace…': '新建工作区…',
  'Skills preloaded on every card': '每个任务预载的技能',
  'New project': '新建项目',
  'A project is a folder or repo, a crew with preloaded skills, and a manager you talk to.': '一个项目包括一个文件夹或仓库、一支预载技能的团队，以及一位与你对话的主管。',
  'Repository': '仓库',
  'Loading repos…': '正在加载仓库…',
  ' Listing GitHub repos…': ' 正在列出 GitHub 仓库…',
  'cloned': '已克隆',
  'Repository URL or path': '仓库 URL 或路径',
  '…or paste a GitHub URL or a local path (e.g. ~/hermes-portal/var/coding-demo)': '…或粘贴 GitHub URL 或本地路径（例如 ~/hermes-portal/var/coding-demo）',
  'Name (defaults to the repo)': '名称（默认使用仓库名）',
  'Workspace name': '工作区名称',
  'Coding Demo': '编程演示',
  'Research & admin': '研究与事务',
  'Folder (optional)': '文件夹（可选）',
  'Project folder': '项目文件夹',
  'The manager works from this folder and points the crew at its files.': '主管在这个文件夹中工作，并把其中的文件指给团队。',
  'Cloning & binding…': '正在克隆并绑定…',
  'Creating…': '创建中…',
  'Create project': '创建项目',
  'Workspace updated.': '工作区已更新。',
  'Swap the crew and the skills every card starts with.': '调整团队成员和每个任务预载的技能。',
  'Save': '保存',
  'Edit': '编辑',
  'Set up': '设置',
  'Pick a file': '选择一个文件',
  'Browse the repo at the base branch or any worker branch.': '浏览基础分支或任一成员分支上的仓库。',
  'Could not open file': '无法打开文件',
  'Binary file — not shown.': '二进制文件，不予显示。',
  'File is too large to preview.': '文件太大，无法预览。',
  'PR opened.': 'PR 已创建。',
  'Pull requests are unavailable here.': '这里无法使用拉取请求。',
  'No commits ahead of the base branch yet.': '还没有领先基础分支的提交。',
  'Open PR': '创建 PR',
  'Opening…': '创建中…',
  'Push & open PR': '推送并创建 PR',
  'Open a pull request?': '创建拉取请求？',
  'Not a coding workspace': '不是编程工作区',
  'Create a coding workspace from a repo to browse code and worker branches.': '从仓库创建编程工作区，即可浏览代码和成员分支。',
  'no remote': '无远程仓库',
  'Changes': '更改',
  'Files': '文件',
  'Worker branches': '成员分支',
  'Could not read branches': '无法读取分支',
  'No worker branches yet': '还没有成员分支',
  'Launch a team here — each card gets its own branch.': '在这里启动团队，每个任务都会有自己的分支。',
  'Could not load diff': '无法加载差异',
  'No committed changes yet': '还没有已提交的更改',
  'Uncommitted in worktree': '工作树中未提交的更改',
  'Select a branch': '选择一个分支',
  'Branch': '分支',
  'Search skills…': '搜索技能…',
  'No skills match': '没有匹配的技能',
  'Drag a skill onto a worker to preload it — or click a skill to toggle it per worker.': '把技能拖到成员上即可预载，或点击技能后逐个成员开关。',
  'Nothing preloaded — drop skills here': '尚未预载技能，把技能拖到这里',
  'New group chat': '新建群聊',
  'Manager': '主管',
  ' · manager': ' · 主管',
  'No manager on the roster yet.': '名单里还没有主管。',
  'Onboard "manager"': '添加“manager”',
  'Reviewer (optional)': '审核员（可选）',
  'Reviewer': '审核员',
  'No reviewer': '不设审核员',
  'Name (optional)': '名称（可选）',
  'Chat name': '对话名称',
  'Weekly admin': '每周事务',
  'Start chat': '开始对话',
  'Group chats': '群聊',
  'working…': '处理中…',
  'Start a group chat': '发起群聊',
  ' — talk to a manager, it runs the crew for you.': '：与主管对话，由它为你调度团队。',
  'Ask for anything — it answers itself or splits the work across the crew.': '想问什么都可以，它会自己回答，或把工作分给团队。',
  'reading the crew’s handoffs…': '正在阅读团队的交接内容…',
  'Thinking': '思考',
  'Input': '输入',
  'Output': '输出',
  ' in': ' 输入',
  ' out': ' 输出',
  ' thinking': ' 思考',
  ' cached': ' 缓存',
  ' tool calls': ' 次工具调用',
  ' messages': ' 条消息',
  'Starting… the session appears once the worker picks the card up.': '正在启动…成员接手任务后会话就会出现。',
  'No session recorded for this card yet.': '这个任务还没有会话记录。',
  'No cards yet': '还没有任务',
  'Session': '会话',
  'Chat archived.': '对话已归档。',
  'Back': '返回',
  'Could not open this chat': '无法打开这个对话',
  'No crew chatter yet': '团队还没有讨论',
  'Comments on this chat’s cards show up here.': '此对话中各任务的评论会显示在这里。',
  'Unarchive': '取消归档',
  'Archive': '归档',
  'Rename chat': '重命名对话',
  'Rename': '重命名',
  'Drop to attach — saved to this project': '松开即可添加附件，文件会保存到此项目',
  'Attach files': '添加附件',
  'Archived — unarchive to continue': '已归档，取消归档后可继续',
  'Send to manager': '发送给主管',
  'Working': '工作中',
  'Brief ready — say hi to the manager.': '项目简报已就绪，和主管打个招呼吧。',
  'Create a project: a folder or repo, a crew, and a manager you talk to.': '创建一个项目：一个文件夹或仓库、一支团队，以及一位与你对话的主管。',
  'Could not list projects': '无法列出项目',
  'No projects yet': '还没有项目',
  'A project pairs a folder or GitHub repo with a crew and a manager.': '项目把一个文件夹或 GitHub 仓库与一支团队和一位主管组合在一起。',
  'This project has no manager chat yet': '这个项目还没有主管对话',
  'Manager — the one you talk to': '主管：与你对话的那一位',
  'Connecting…': '连接中…',
  'Live': '进行中',
  'Watching': '待命',
  'Chat': '对话',
  'Code': '代码',
  'The Projects backend is not enabled': '项目后端尚未启用',
  'Could not reach Projects': '无法连接项目后端',
  'Run: hermes plugins enable mission-control': '请运行：hermes plugins enable mission-control',
  'link does not open': '链接打不开',
  'in Drive trash': '在 Drive 回收站中',
  'Open the conversation this came from': '打开它来源的对话',
  'Copy link': '复制链接',
  'Open': '打开',
  'Could not load artifacts': '无法加载产物',
  'Nothing matches': '没有匹配项',
  'No artifacts yet': '还没有产物',
  'Slides, Docs, files and links your projects, workers and chats produce show up here.': '你的项目、成员和对话产出的幻灯片、文档、文件和链接都会显示在这里。',
  'Open project': '打开项目',
  'By project': '按项目',
  'Recent': '最近',
  'Search artifacts…': '搜索产物…',
  'Open Projects': '打开项目',
  'Projects: Workers': '项目：成员',
  'Projects: Toggle opening on launch': '项目：切换启动时是否打开',
  'The Webapp now opens on Projects.': 'Webapp 现在启动时打开项目页。',
  'The Webapp now opens on a new chat.': 'Webapp 现在启动时打开新对话。',
  'Idle': '空闲',
  'Board': '看板',
  '{0}d': '{0} 天',
  '{0}h': '{0} 小时',
  '{0}m': '{0} 分钟',
  '{0}s': '{0} 秒',
  '{0} ago': '{0}前',
  'Archived': '已归档',
  'Blocked': '受阻',
  'Done': '已完成',
  'Ready': '就绪',
  'In review': '审核中',
  'Running': '运行中',
  'Scheduled': '已定时',
  'Waiting': '等待中',
  'Triage': '待分类',
  'Needs attention': '需要处理',
  'Queued': '排队中',
  'Worker': '成员',
  'progress': '进度',
  'working': '处理中',
  'loading': '加载中',
  'planning': '规划中',
  'launching': '启动中',
  'sending': '发送中',
  'creating': '创建中',
  'Triage my inbox': '整理我的收件箱',
  'Triage my unread email from the last 24 hours: group it into urgent / needs reply / FYI, and draft replies for anything that needs one.': '整理我过去 24 小时的未读邮件：分成紧急 / 需要回复 / 仅供参考三类，并为需要回复的邮件起草回复。',
  'Research → Google Doc': '调研 → Google Doc',
  'Research the current state of open-source agent frameworks and write the findings up as a Google Doc with a short executive summary.': '调研开源智能体框架的现状，把结论写成一份 Google Doc，并附上简短的摘要。',
  'Plan my week': '规划我的一周',
  'Look at my calendar for the next 7 days and propose a focused weekly plan with deep-work blocks and prep notes for each meeting.': '查看我未来 7 天的日历，给出一份重点明确的周计划，包含深度工作时段和每场会议的准备要点。',
  'Compare two options': '比较两个方案',
  'Give a 3-bullet comparison of SQLite vs DuckDB for a personal agent\'s local memory store, with a one-line verdict.': '用 3 个要点比较 SQLite 和 DuckDB 作为个人智能体本地记忆存储的优劣，并给出一句话结论。',
  'Sub-goal for {0}': '{0} 的子目标',
  '{0}\'s part — leave empty to let Hermes decide': '{0} 负责的部分，留空则由 Hermes 决定',
  '{0} skill': '{0} 个技能',
  '{0} skills': '{0} 个技能',
  'checked {0}': '{0}检查',
  'Open {0}': '打开 {0}',
  '{0} working · {1}': '{0} 工作中 · {1}',
  '{0}/{1} cards done': '已完成 {0}/{1} 个任务',
  '{0}: {1}': '{0}：{1}',
  'Idle · finished {0}': '空闲 · {0}完成',
  '{0} team in flight · {1} of {2} workers busy': '{0} 个团队进行中 · {2} 名成员中 {1} 名忙碌',
  '{0} teams in flight · {1} of {2} workers busy': '{0} 个团队进行中 · {2} 名成员中 {1} 名忙碌',
  'All quiet. {0} worker standing by.': '一切平静。{0} 名成员待命中。',
  'All quiet. {0} workers standing by.': '一切平静。{0} 名成员待命中。',
  '{0}, {1}.': '{0}，{1}。',
  'Working · {0}': '工作中 · {0}',
  'Done in {0}': '用时 {0}',
  'Workers · {0}/{1}': '成员 · {0}/{1}',
  'Message {0}…': '给 {0} 发消息…',
  'worker': '成员',
  '· started {0} · {1}': '· {0}开始 · {1}',
  'Email': '邮件',
  'Research': '研究',
  'Office files': '办公文件',
  'Writing': '写作',
  'Search {0} skills…': '搜索 {0} 个技能…',
  '{0} is onboarded and ready for teams.': '{0} 已添加，可以加入团队了。',
  'A new Hermes profile cloned from {0}: same model routing, every skill library, shared memory and Google access.': '从 {0} 克隆的新 Hermes 配置：相同的模型路由、全部技能库、共享记忆和 Google 访问权限。',
  'an existing worker': '现有成员',
  '{0} · {1} skills': '{0} · {1} 个技能',
  'Preload skills': '预载技能',
  'Preloaded skills saved for {0}.': '已保存 {0} 的预载技能。',
  '{0} · skills': '{0} · 技能',
  '{0} skills reachable on demand from {1} libraries. Check the ones to preload into every turn.': '可从 {1} 个技能库按需调用 {0} 个技能。勾选要预载进每一轮对话的技能。',
  'OpenAI first': 'OpenAI 优先',
  'Claude API first': 'Claude API 优先',
  'Claude Max subscription': 'Claude Max 订阅',
  '{0} now runs on {1}. Takes effect on its next card or chat turn.': '{0} 现在使用 {1}。将在它的下一个任务或下一轮对话生效。',
  'Model provider · now: {0}': '模型服务商 · 当前：{0}',
  'Model provider for {0}': '{0} 的模型服务商',
  'Idle · last done {0}': '空闲 · 上次完成：{0}',
  '{0} done': '已完成 {0} 个',
  'This deletes the {0} profile (its sessions and private files). Shared memory and your Google token are untouched.': '这会删除 {0} 配置（包括它的会话和私有文件）。共享记忆和你的 Google 令牌不受影响。',
  '{0} offboarded.': '{0} 已移除。',
  'Offboard {0}?': '移除 {0}？',
  'Coding': '编程',
  'Work': '工作',
  'A GitHub repo. Every worker gets its own git worktree and branch; you review diffs and open PRs.': '一个 GitHub 仓库。每名成员都有自己的 git 工作树和分支，你来审阅差异并创建 PR。',
  'Email, calendar, Docs, papers and office files. The crew comes preloaded with work skills.': '邮件、日历、Docs、论文和办公文件。团队预载了办公技能。',
  '{0} pack': '{0}技能包',
  'Project {0} is ready.': '项目 {0} 已就绪。',
  'Search {0}\'s repos…': '搜索 {0} 的仓库…',
  'Remote repos clone to {0}/<name>. A Hermes project binds the repo to the board, so every card runs in .worktrees/<task> on its own branch.': '远程仓库会克隆到 {0}/<name>。Hermes 项目把仓库绑定到看板，每个任务都在 .worktrees/<task> 中自己的分支上运行。',
  '{0} · workspace': '{0} · 工作区',
  'Coding workspace on {0}': '{0} 上的编程工作区',
  '{0} workspace': '{0}工作区',
  '· {0} skills preloaded': '· 预载 {0} 个技能',
  '{0} lines · {1} B · {2}': '{0} 行 · {1} B · {2}',
  'PR opened: {0}': 'PR 已创建：{0}',
  'open': '开放',
  'closed': '已关闭',
  'merged': '已合并',
  'This pushes {0} to origin and runs gh pr create --head {0} --fill.': '这会把 {0} 推送到 origin，并运行 gh pr create --head {0} --fill。',
  '{0} uncommitted': '{0} 处未提交',
  '{0} commit ahead of {1}, {2} behind': '领先 {1} {0} 个提交，落后 {2} 个',
  '{0} commits ahead of {1}, {2} behind': '领先 {1} {0} 个提交，落后 {2} 个',
  ' · worktree {0}': ' · 工作树 {0}',
  'Diff vs {0}': '与 {0} 的差异',
  'onboarding': '添加中',
  'live': '进行中',
  '{0} skills from {1} libraries. Every worker can reach all of them on demand — drag one onto a worker to preload it into every turn.': '共 {0} 个技能，来自 {1} 个技能库。每名成员都能按需调用全部技能；把技能拖到成员上，即可预载进每一轮对话。',
  'All · {0}': '全部 · {0}',
  'Toggle {0} per worker, or drag any skill onto a card.': '逐个成员开关 {0}，或把任意技能拖到卡片上。',
  '{0} preloaded on {1}.': '已为 {1} 预载 {0}。',
  'Preload {0} on {1}': '为 {1} 预载 {0}',
  'Remove {0} from {1}': '从 {1} 移除 {0}',
  '{0} onboarded from {1}.': '已从 {1} 添加 {0}。',
  'You talk to the manager; it hands work to the crew as cards on {0} and reports back.': '你与主管对话；它把工作作为 {0} 上的任务交给团队，并向你汇报。',
  'No manager on the roster yet. Onboard one from {0}:': '名单里还没有主管。从 {0} 添加一位：',
  'Crew · {0}': '团队成员 · {0}',
  '{0} manages {1}': '{0} 管理 {1}',
  'Say hi to {0}': '和 {0} 打个招呼',
  'Session · {0} · {1}': '会话 · {0} · {1}',
  'Run {0} · {1}': '第 {0} 次运行 · {1}',
  'took {0}': '用时 {0}',
  'started {0}': '{0}开始',
  'The model spent {0} thinking tokens; this provider doesn\'t return the thinking text.': '模型用了 {0} 个思考 token；该服务商不返回思考内容。',
  'Comment posted on {0}.': '评论已发布到 {0}。',
  '{0} card in this chat': '此对话中有 {0} 个任务',
  '{0} cards in this chat': '此对话中有 {0} 个任务',
  '{0} hasn\'t handed {1} anything in this chat.': '{0} 在此对话中还没有给 {1} 分配任务。',
  ' · working {0}': ' · 已工作 {0}',
  ' · done in {0}': ' · 用时 {0}',
  'Raw worker log · {0}': '成员原始日志 · {0}',
  'Message {0}': '给 {0} 发消息',
  'Message {0} (comment on {1})…': '给 {0} 发消息（在 {1} 上评论）…',
  'Send to {0}': '发送给 {0}',
  'uploading': '上传中',
  'refreshing': '刷新中',
  'Team thread · {0}': '团队讨论 · {0}',
  '{0} · reviewer': '{0} · 审核员',
  ' · reviewer {0}': ' · 审核员 {0}',
  ' · board {0}': ' · 看板 {0}',
  'Crew · {0} cards': '团队 · {0} 个任务',
  '{0} message(s) queued after this turn': '本轮结束后还有 {0} 条消息排队',
  'Remove {0}': '移除 {0}',
  'Message {0}… (drop or paste files)': '给 {0} 发消息…（可拖入或粘贴文件）',
  '{0} is ready when you are.': '{0} 已就绪，随时可以开始。',
  '{0} in progress': '{0} 个进行中',
  '{0} delivered': '{0} 个已交付',
  '{0} projects · {1} with work in flight. Open one to talk to its manager.': '{0} 个项目 · {1} 个有工作进行中。打开一个项目与它的主管对话。',
  '{0} projects · all quiet. Open one to talk to its manager.': '{0} 个项目 · 一切平静。打开一个项目与它的主管对话。',
  'Updated {0}': '{0}更新',
  '{0} team in flight — open Projects': '{0} 个团队进行中，点击打开项目',
  '{0} teams in flight — open Projects': '{0} 个团队进行中，点击打开项目',
  'Study': '学习',
  'Slides': '幻灯片',
  'Docs': '文档',
  'Sheets': '表格',
  'Links': '链接',
  'mentioned {0}×': '被提及 {0} 次',
  '{0} · updated {1}': '{0} 项 · {1}更新',
  '{0} items': '{0} 项',
  'Verifying': '验证中',
  'Synthesizing': '汇总中',
  'Workers {0}/{1}': '成员 {0}/{1}',
  'Narrated video': '讲解视频',
  'Interactive page': '交互页面',
  '{0} · uploaded': '{0} · 已上传',
  'Other Hermes sessions': '其他 Hermes 会话',
  '{0} card(s) finished ({1}) — handing back to {2}.': '{0} 个任务已完成（{1}），交回给 {2}。',
  'Group chat created on {0}: {1} manages {2}.': '已在 {0} 上创建群聊：{1} 管理 {2}。',
  'This repo has no `origin` remote, so there is nowhere to open a PR.': '这个仓库没有 `origin` 远程，无处创建 PR。',
  'origin is not on GitHub ({0}).': 'origin 不在 GitHub 上（{0}）。'
}
let LOCALE = 'en'
const isZh = () => String(LOCALE).toLowerCase().startsWith('zh')
/** Translate an English UI string; `{0}`, `{1}` are filled from args. */
const tr = (s, ...args) => {
  let out = (isZh() && ZH[s]) || s
  args.forEach((a, i) => { out = out.replaceAll(`{${i}}`, () => String(a)) })
  return out
}
/** Wrap a registered root component: tracks the app locale and remounts on a switch. */
const localized = Component => props => {
  const { locale } = useI18n()
  LOCALE = locale
  return h(Component, { ...props, key: locale })
}

// Fixed strings the backend sends with a value baked in (team phase, artifact type, chat events).
const trPattern = (text, patterns) => {
  for (const [re, key] of patterns) {
    const m = re.exec(text || '')

    if (m) {
      return tr(key, ...m.slice(1))
    }
  }

  return tr(text)
}
const trPhase = phase => trPattern(phase, [[/^Workers (\d+)\/(\d+)$/, 'Workers {0}/{1}']])
const trType = label => trPattern(label, [[/^(.+) · uploaded$/, '{0} · uploaded']])
const trReason = reason => trPattern(reason, [[/^origin is not on GitHub \((.*)\)\.$/, 'origin is not on GitHub ({0}).']])
const trEvent = text =>
  trPattern(text, [
    [/^(\d+) card\(s\) finished \((.*)\) — handing back to (.+)\.$/, '{0} card(s) finished ({1}) — handing back to {2}.'],
    [/^Group chat created on (.+?): (.+?) manages (.*)\.$/, 'Group chat created on {0}: {1} manages {2}.']
  ])
const groupName = group => (group.type === 'project' ? group.name : tr(group.name))

const ID = 'mission-control'
const PATH = '/projects'
const LEGACY_PATH = '/mission-control'
const KEY = ['mission-control']

// ── runtime wiring (set in register) ─────────────────────────────────────────

let rest = null
let storage = null

const $board = atom('')
const $view = atom('home')
const $teamId = atom(null)
const $draft = atom('')

function api(path, opts) {
  if (!rest) {
    return Promise.reject(new Error(tr('Projects is not loaded')))
  }

  return rest(path, opts)
}

function q(board) {
  return board ? `?board=${encodeURIComponent(board)}` : ''
}

function errText(err) {
  const raw = err instanceof Error ? err.message : String(err)
  const brace = raw.indexOf('{')

  if (brace !== -1) {
    try {
      const parsed = JSON.parse(raw.slice(brace))

      if (typeof parsed.detail === 'string') {
        return parsed.detail
      }

      if (Array.isArray(parsed.detail) && parsed.detail[0]?.msg) {
        return parsed.detail[0].msg
      }
    } catch {
      // not JSON
    }
  }

  return raw
}

const isMissingBackend = err => /^(404|501)\b/.test(err instanceof Error ? err.message : String(err))

// ── formatting ───────────────────────────────────────────────────────────────

const UNIT = { day: 'd', hour: 'h', minute: 'm', second: 's' }

function span(ms) {
  const { unit, value } = coarseElapsed(Math.max(0, ms))

  return tr(`{0}${UNIT[unit]}`, value)
}

const ago = sec => (sec ? (Date.now() - sec * 1000 < 45_000 ? tr('just now') : tr('{0} ago', span(Date.now() - sec * 1000))) : '')
const elapsed = (from, to) => (from ? span(((to ?? Date.now() / 1000) - from) * 1000) : '')

function useTick(ms, on = true) {
  const [, force] = useState(0)

  useEffect(() => {
    if (!on) {
      return undefined
    }

    const id = window.setInterval(() => force(n => n + 1), ms)

    return () => window.clearInterval(id)
  }, [ms, on])
}

function greeting() {
  const hour = new Date().getHours()

  return hour < 5 ? tr('Up late') : hour < 12 ? tr('Good morning') : hour < 18 ? tr('Good afternoon') : tr('Good evening')
}

const titleCase = s => (s ? s.charAt(0).toUpperCase() + s.slice(1) : '')

const workerLabel = w => w.display_name || w.name

function modelLabel(w) {
  const provider = (w.provider || '').replace(/^custom:/, '')

  if (!w.model && !provider) {
    return tr('inherits default')
  }

  return [w.model, provider && provider !== w.model ? provider : null].filter(Boolean).join(' · ')
}

const STATUS_LABEL = {
  archived: 'Archived',
  blocked: 'Blocked',
  done: 'Done',
  ready: 'Ready',
  review: 'In review',
  running: 'Running',
  scheduled: 'Scheduled',
  todo: 'Waiting',
  triage: 'Triage'
}

const STATE_LABEL = { blocked: 'Needs attention', done: 'Delivered', queued: 'Queued', running: 'Live' }
const ROLE_LABEL = { synthesizer: 'Synthesizer', verifier: 'Verifier', worker: 'Worker' }

const tone = status =>
  status === 'done'
    ? 'good'
    : status === 'running' || status === 'review'
      ? 'live'
      : status === 'blocked'
        ? 'warn'
        : 'idle'

// ── data ─────────────────────────────────────────────────────────────────────

function useOverview(board, { background = false } = {}) {
  return useQuery({
    queryKey: [...KEY, 'overview', board],
    queryFn: () => api(`/overview${q(board)}`),
    refetchInterval: query => {
      const stats = query.state.data?.stats
      const live = stats && stats.running + stats.queued + stats.active_workers > 0

      return background ? (live ? 20_000 : 60_000) : live ? 3_000 : 12_000
    },
    retry: (count, err) => !isMissingBackend(err) && count < 2
  })
}

function useTeam(board, id) {
  return useQuery({
    enabled: Boolean(id),
    queryKey: [...KEY, 'team', board, id],
    queryFn: () => api(`/teams/${encodeURIComponent(id)}${q(board)}`),
    refetchInterval: query => {
      const state = query.state.data?.state

      return state === 'running' || state === 'queued' ? 2_500 : 15_000
    }
  })
}

function useSkills(profile) {
  return useQuery({
    enabled: Boolean(profile),
    queryKey: [...KEY, 'skills', profile],
    queryFn: () => host.skills.list(profile),
    staleTime: 60_000
  })
}

// ── atoms of UI ──────────────────────────────────────────────────────────────

// Typed-but-unsent text survives leaving the page (per chat / per card), like a mail draft.
function useDraft(key) {
  const storeKey = `draft:${key}`
  const [text, setTextState] = useState(() => storage?.get(storeKey, '') || '')

  useEffect(() => {
    setTextState(storage?.get(storeKey, '') || '')
  }, [storeKey])

  const setText = value => {
    setTextState(value)

    if (value) {
      storage?.set(storeKey, value)
    } else {
      storage?.remove(storeKey)
    }
  }

  return [text, setText]
}

function Avatar({ name, size = 24, ring }) {
  return h(
    'span',
    { className: 'mc-avatar', 'data-ring': ring || undefined, style: { width: size, height: size } },
    h(Blobatar, { name: name || '?', size, alt: '', draggable: false })
  )
}

function Dot({ status, pulse }) {
  return h('span', { className: 'mc-dot', 'data-tone': tone(status), 'data-pulse': pulse || undefined })
}

function Pill({ status, children }) {
  return h(
    'span',
    { className: 'mc-pill', 'data-tone': tone(status) },
    status === 'running' || status === 'review' ? h(GlyphSpinner, { className: 'mc-spin', ariaLabel: tr('working') }) : null,
    children ?? tr(STATUS_LABEL[status] ?? status)
  )
}

function StatePill({ state }) {
  const map = { blocked: 'blocked', done: 'done', queued: 'todo', running: 'running', archived: 'archived' }

  return h(Pill, { status: map[state] || state }, tr(STATE_LABEL[state] || state))
}

function Segments({ nodes }) {
  return h(
    'div',
    { className: 'mc-seg', role: 'img', 'aria-label': tr('progress') },
    nodes.map(n => h('span', { key: n.id, 'data-tone': tone(n.status), title: `${tr(ROLE_LABEL[n.role])} · ${n.assignee} · ${tr(STATUS_LABEL[n.status] || n.status)}` }))
  )
}

function SectionHead({ title, count, children }) {
  return h(
    'div',
    { className: 'mc-section-head' },
    h('h2', null, title),
    count != null ? h('span', { className: 'mc-count' }, count) : null,
    h('div', { className: 'mc-section-tools' }, children)
  )
}

function Empty({ icon, title, children, action }) {
  return h(
    'div',
    { className: 'mc-empty' },
    h(Codicon, { name: icon, size: '1.1rem' }),
    h('div', { className: 'mc-empty-title' }, title),
    children ? h('div', { className: 'mc-empty-body' }, children) : null,
    action || null
  )
}

function Markdown({ text }) {
  if (!text) {
    return null
  }

  return h('div', { className: 'mc-md' }, h(MessageTextContent, { text, media: false }))
}

// ── blackboard values (structured worker handoffs) ───────────────────────────

const humanKey = k => String(k).replace(/[_-]+/g, ' ')

function Value({ value, depth = 0 }) {
  if (value == null || value === '') {
    return h('span', { className: 'mc-muted' }, '—')
  }

  if (typeof value === 'string') {
    return value.length > 140 || value.includes('\n') ? h(Markdown, { text: value }) : h('span', null, value)
  }

  if (typeof value !== 'object') {
    return h('span', { className: 'mc-mono' }, String(value))
  }

  if (Array.isArray(value)) {
    if (value.every(v => typeof v !== 'object' || v === null)) {
      if (value.length <= 8 && value.every(v => String(v).length <= 24)) {
        return h('span', null, value.map(String).join(', '))
      }

      return h('ul', { className: 'mc-list' }, value.map((v, i) => h('li', { key: i }, String(v))))
    }

    return h('div', { className: 'mc-kv' }, value.map((v, i) => h(Value, { key: i, value: v, depth: depth + 1 })))
  }

  if (depth > 2) {
    return h('code', { className: 'mc-mono mc-wrap-any' }, JSON.stringify(value))
  }

  return h(
    'dl',
    { className: 'mc-kv' },
    Object.entries(value).map(([k, v]) =>
      h(Fragment, { key: k }, h('dt', null, humanKey(k)), h('dd', null, h(Value, { value: v, depth: depth + 1 })))
    )
  )
}

// ── composer (spawn a team) ──────────────────────────────────────────────────

function defaultRoles(workers) {
  const names = workers.map(w => w.name)
  const verifier = names.find(n => /review|verif|check/i.test(n)) || names[names.length - 1] || ''
  const rest = names.filter(n => n !== verifier)
  const synthesizer = rest.length >= 3 ? rest[rest.length - 1] : rest[0] || verifier
  const crew = rest.filter(n => n !== synthesizer)

  return { crew: crew.length ? crew : rest.slice(0, 1), synthesizer, verifier }
}

const SUGGESTIONS = [
  { icon: 'mail', label: 'Triage my inbox', goal: 'Triage my unread email from the last 24 hours: group it into urgent / needs reply / FYI, and draft replies for anything that needs one.' },
  { icon: 'file-text', label: 'Research → Google Doc', goal: 'Research the current state of open-source agent frameworks and write the findings up as a Google Doc with a short executive summary.' },
  { icon: 'calendar', label: 'Plan my week', goal: 'Look at my calendar for the next 7 days and propose a focused weekly plan with deep-work blocks and prep notes for each meeting.' },
  { icon: 'law', label: 'Compare two options', goal: 'Give a 3-bullet comparison of SQLite vs DuckDB for a personal agent\'s local memory store, with a one-line verdict.' }
]

function CrewChip({ worker, on, onToggle, busy }) {
  return h(
    'button',
    { type: 'button', className: 'mc-chip', 'data-on': on, onClick: onToggle, 'aria-pressed': on },
    h(Avatar, { name: worker.name, size: 20, ring: busy ? 'live' : undefined }),
    h('span', null, workerLabel(worker))
  )
}

function RolePicker({ label, value, onChange, workers }) {
  return h(
    'label',
    { className: 'mc-field' },
    h('span', { className: 'mc-field-label' }, label),
    h(
      Select,
      { value, onValueChange: onChange },
      h(SelectTrigger, { className: 'mc-select' }, h(SelectValue, null)),
      h(
        SelectContent,
        null,
        workers.map(w => h(SelectItem, { key: w.name, value: w.name }, workerLabel(w)))
      )
    )
  )
}

function SkillPicker({ profile, selected, onChange, trigger, hint }) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const { data: skills, isLoading, error } = useSkills(open ? profile : null)

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase()
    const list = (skills || []).filter(s => s.enabled !== false)

    return term ? list.filter(s => `${s.name} ${s.description} ${s.category}`.toLowerCase().includes(term)) : list
  }, [skills, search])

  const toggle = name => onChange(selected.includes(name) ? selected.filter(s => s !== name) : [...selected, name])

  return h(
    Popover,
    { open, onOpenChange: setOpen },
    h(PopoverTrigger, { asChild: true }, trigger),
    h(
      PopoverContent,
      { align: 'start', className: 'mc-popover', style: { width: 340, padding: 0 } },
      h(
        'div',
        { className: 'mc-pop-head' },
        h(SearchField, { placeholder: tr('Find a skill…'), value: search, onChange: setSearch, variant: 'underline' })
      ),
      hint ? h('div', { className: 'mc-pop-hint' }, hint) : null,
      h(
        'div',
        { className: 'mc-pop-list' },
        error
          ? h('div', { className: 'mc-pop-hint' }, errText(error))
          : isLoading
            ? h('div', { className: 'mc-pop-hint' }, h(GlyphSpinner, { ariaLabel: tr('loading') }), tr(' Loading skills…'))
            : filtered.length === 0
              ? h('div', { className: 'mc-pop-hint' }, tr('No skills match.'))
              : filtered.map(s =>
                  h(
                    'label',
                    { key: s.name, className: 'mc-skill-row' },
                    h(Checkbox, { checked: selected.includes(s.name), onCheckedChange: () => toggle(s.name) }),
                    h(
                      'span',
                      { className: 'mc-skill-text' },
                      h('span', { className: 'mc-skill-name' }, s.name),
                      h('span', { className: 'mc-skill-desc' }, s.description)
                    )
                  )
                )
      )
    )
  )
}

function Composer({ overview, onLaunched }) {
  const qc = useQueryClient()
  const workers = overview.workers
  const draft = useValue($draft)
  const inputRef = useRef(null)
  const ws = overview.workspace
  const saved = ws?.crew || storage?.get('crew', null)
  const defaults = useMemo(() => defaultRoles(workers), [workers])
  const valid = n => workers.some(w => w.name === n)

  const [crew, setCrew] = useState(() => (saved?.workers || saved?.crew || defaults.crew).filter(valid))
  const [verifier, setVerifier] = useState(() => (valid(saved?.verifier) ? saved.verifier : defaults.verifier))
  const [synthesizer, setSynthesizer] = useState(() => (valid(saved?.synthesizer) ? saved.synthesizer : defaults.synthesizer))
  const [mode, setMode] = useState(() => storage?.get('planMode', 'auto') || 'auto')
  const [subgoals, setSubgoals] = useState({})
  const [skills, setSkills] = useState(() => ws?.skills || [])
  const [submitKey, setSubmitKey] = useState(() => randomUuid())

  useEffect(() => {
    storage?.set('crew', { crew, synthesizer, verifier })
  }, [crew, verifier, synthesizer])

  useEffect(() => {
    storage?.set('planMode', mode)
  }, [mode])

  useEffect(() => {
    const el = inputRef.current

    if (el) {
      el.style.height = 'auto'
      el.style.height = `${Math.min(el.scrollHeight, 240)}px`
    }
  }, [draft])

  const busyNames = new Set(workers.filter(w => w.current && (w.current.status === 'running' || w.current.status === 'review')).map(w => w.name))

  const plan = useMutation({
    mutationFn: () => api('/plan', { method: 'POST', body: { goal: draft, workers: crew }, timeoutMs: 150_000 }),
    onSuccess: data => {
      setSubgoals(Object.fromEntries(data.subgoals.map(s => [s.profile, { body: s.body, title: s.title }])))
      setMode('custom')
    },
    onError: err => host.notify({ kind: 'error', message: errText(err) })
  })

  const launch = useMutation({
    mutationFn: () =>
      api(`/teams${q($board.get())}`, {
        method: 'POST',
        timeoutMs: 180_000,
        body: {
          goal: draft.trim(),
          idempotency_key: submitKey,
          skills,
          synthesizer,
          verifier,
          workers: crew.map(profile => ({
            body: mode === 'custom' ? subgoals[profile]?.body || '' : '',
            profile,
            title: mode === 'custom' ? subgoals[profile]?.title || '' : ''
          }))
        }
      }),
    onSuccess: data => {
      host.notify({ kind: 'success', message: tr('Team launched — workers are picking it up.') })
      $draft.set('')
      storage?.remove('draft')
      setSubgoals({})
      setSkills(ws?.skills || [])
      setSubmitKey(randomUuid())
      void qc.invalidateQueries({ queryKey: [...KEY, 'overview'] })
      onLaunched(data.root_id)
    },
    onError: err => host.notify({ kind: 'error', message: errText(err) })
  })

  const canLaunch = draft.trim().length > 0 && crew.length > 0 && verifier && synthesizer && !launch.isPending
  const toggleCrew = name => setCrew(c => (c.includes(name) ? c.filter(n => n !== name) : [...c, name]))
  const setSub = (profile, field, value) => setSubgoals(s => ({ ...s, [profile]: { ...s[profile], [field]: value } }))
  const ordered = workers.filter(w => crew.includes(w.name))
  const firstWorker = crew[0] || workers[0]?.name

  return h(
    'div',
    { className: 'mc-composer', 'data-busy': launch.isPending || undefined },
    h('textarea', {
      'aria-label': tr('Team goal'),
      className: 'mc-goal',
      disabled: launch.isPending,
      onChange: e => {
        $draft.set(e.target.value)
        storage?.set('draft', e.target.value)
      },
      onKeyDown: e => {
        if (isSubmitEnter(e) && !e.shiftKey && (e.metaKey || e.ctrlKey || !e.altKey)) {
          e.preventDefault()

          if (canLaunch) {
            launch.mutate()
          }
        }
      },
      placeholder: workers.length ? tr('What should your team get done?') : tr('Onboard a worker first, then give the team a goal…'),
      ref: inputRef,
      rows: 2,
      value: draft
    }),
    mode === 'custom' && ordered.length > 0
      ? h(
          'div',
          { className: 'mc-subgoals' },
          ordered.map(w =>
            h(
              'div',
              { key: w.name, className: 'mc-subgoal' },
              h(Avatar, { name: w.name, size: 22 }),
              h(
                'div',
                { className: 'mc-subgoal-fields' },
                h(Input, {
                  'aria-label': tr('Sub-goal for {0}', w.name),
                  onChange: e => setSub(w.name, 'title', e.target.value),
                  placeholder: tr("{0}'s part — leave empty to let Hermes decide", workerLabel(w)),
                  value: subgoals[w.name]?.title || ''
                }),
                subgoals[w.name]?.body && subgoals[w.name].body !== subgoals[w.name].title
                  ? h('div', { className: 'mc-subgoal-body' }, subgoals[w.name].body)
                  : null
              )
            )
          )
        )
      : null,
    h(
      'div',
      { className: 'mc-composer-foot' },
      h(
        'div',
        { className: 'mc-foot-left' },
        h('span', { className: 'mc-foot-label' }, tr('Crew')),
        workers
          .filter(w => w.name !== verifier && w.name !== synthesizer)
          .map(w => h(CrewChip, { key: w.name, worker: w, on: crew.includes(w.name), onToggle: () => toggleCrew(w.name), busy: busyNames.has(w.name) })),
        h(
          Popover,
          null,
          h(
            PopoverTrigger,
            { asChild: true },
            h(
              'button',
              { type: 'button', className: 'mc-chip mc-chip-ghost', title: tr('Verifier and synthesizer') },
              h(Codicon, { name: 'git-merge', size: '0.8rem' }),
              h('span', null, `${verifier || '—'} → ${synthesizer || '—'}`)
            )
          ),
          h(
            PopoverContent,
            { align: 'start', className: 'mc-popover', style: { width: 300 } },
            h('div', { className: 'mc-pop-title' }, tr('Who closes the loop')),
            h(
              'p',
              { className: 'mc-pop-hint mc-pop-hint-flush' },
              tr('Workers run in parallel. The verifier gates their output, then the synthesizer writes the deliverable.')
            ),
            h(RolePicker, { label: tr('Verifier'), value: verifier, onChange: setVerifier, workers }),
            h(RolePicker, { label: tr('Synthesizer'), value: synthesizer, onChange: setSynthesizer, workers })
          )
        ),
        h(SkillPicker, {
          hint: tr('Load these skills on every worker card of this team. Workers can already reach every skill on demand.'),
          onChange: setSkills,
          profile: firstWorker,
          selected: skills,
          trigger: h(
            'button',
            { type: 'button', className: 'mc-chip mc-chip-ghost', 'data-on': skills.length > 0 },
            h(Codicon, { name: 'library', size: '0.8rem' }),
            h('span', null, skills.length ? tr(skills.length === 1 ? '{0} skill' : '{0} skills', skills.length) : tr('Skills'))
          )
        })
      ),
      h(
        'div',
        { className: 'mc-foot-right' },
        h(SegmentedControl, {
          onChange: setMode,
          options: [
            { id: 'auto', label: tr('Auto-plan') },
            { id: 'custom', label: tr('Sub-goals') }
          ],
          sizing: 'content',
          value: mode
        }),
        mode === 'custom'
          ? h(
              Tip,
              { label: tr('Have Hermes draft a sub-goal for each worker') },
              h(
                Button,
                {
                  'aria-label': tr('Draft sub-goals with Hermes'),
                  disabled: !draft.trim() || crew.length === 0 || plan.isPending,
                  onClick: () => plan.mutate(),
                  size: 'sm',
                  variant: 'ghost'
                },
                plan.isPending ? h(GlyphSpinner, { ariaLabel: tr('planning') }) : h(Codicon, { name: 'sparkle', size: '0.8rem' }),
                plan.isPending ? tr('Planning…') : tr('Draft')
              )
            )
          : null,
        h(
          Tip,
          { label: launch.isPending ? tr('Planning and launching…') : tr('Launch team (Enter)') },
          h(
            'button',
            {
              'aria-label': tr('Launch team'),
              className: 'mc-send',
              disabled: !canLaunch,
              onClick: () => launch.mutate(),
              type: 'button'
            },
            launch.isPending ? h(GlyphSpinner, { ariaLabel: tr('launching') }) : h(Codicon, { name: 'arrow-up', size: '1rem' })
          )
        )
      )
    ),
    launch.isPending
      ? h(
          'div',
          { className: 'mc-composer-status' },
          mode === 'auto' ? tr('Hermes is splitting the goal across the crew…') : tr('Creating the team…')
        )
      : null
  )
}


// ── always-on machines ───────────────────────────────────────────────────────

function ServerCard() {
  const { data, error, isLoading } = useQuery({
    queryKey: [...KEY, 'servers'],
    queryFn: () => api('/servers', { timeoutMs: 30_000 }),
    refetchInterval: 30_000,
    staleTime: 15_000
  })

  const machines = data?.machines || []
  const self = machines.find(m => m.is_self)

  return h(
    'div',
    { className: 'mc-card mc-servers' },
    h(
      'div',
      { className: 'mc-servers-head' },
      h(Codicon, { name: 'server-environment', size: '0.85rem' }),
      h('span', null, tr('Always-on')),
      h('span', { className: 'mc-grow' }),
      data ? h('span', { className: 'mc-faint' }, data.tailscale ? tr('checked {0}', ago(data.checked_at)) : tr('tailscale CLI unavailable')) : null
    ),
    isLoading
      ? h(Skeleton, { style: { height: 44, margin: 8 } })
      : error
        ? h('div', { className: 'mc-pop-hint' }, errText(error))
        : machines.map(m =>
            h(
              'div',
              { key: m.id, className: 'mc-server' },
              h('span', { className: 'mc-dot', 'data-tone': m.online ? 'good' : m.online === false ? 'bad' : 'idle' }),
              h(
                'div',
                { className: 'mc-grow mc-minw0' },
                h(
                  'div',
                  { className: 'mc-server-name' },
                  m.label,
                  m.is_self ? h('span', { className: 'mc-ws-mode' }, tr('this page')) : null
                ),
                h(
                  'div',
                  { className: 'mc-faint mc-ellipsis' },
                  [
                    m.provider,
                    m.ip,
                    m.is_self ? data.self.hostname : m.online ? `${m.http}${m.latency_ms != null ? ` · ${m.latency_ms} ms` : ''}` : m.error || (m.tailnet_online === false ? tr('offline on tailnet') : tr('unreachable'))
                  ]
                    .filter(Boolean)
                    .join(' · ')
                )
              ),
              m.is_self
                ? null
                : h(
                    Button,
                    { onClick: () => window.open(m.board, '_blank', 'noopener'), size: 'xs', variant: 'ghost', title: m.board },
                    h(Codicon, { name: 'link-external', size: '0.75rem' }),
                    m.id === 'cloud' ? tr('Open cloud board') : self?.id === 'cloud' ? tr('Open Mac board') : tr('Open {0}', m.label)
                  )
            )
          )
  )
}

// ── home: stats, teams, workers rail ─────────────────────────────────────────

function Stat({ label, value, tone: t, icon }) {
  return h(
    'div',
    { className: 'mc-stat', 'data-tone': t },
    h('div', { className: 'mc-stat-label' }, h(Codicon, { name: icon, size: '0.75rem' }), label),
    h('div', { className: 'mc-stat-value' }, value)
  )
}

function TeamCard({ team, onOpen, workersByName }) {
  const assignees = [...new Set(team.nodes.map(n => n.assignee).filter(Boolean))]
  const running = team.nodes.filter(n => n.status === 'running' || n.status === 'review')
  useTick(5_000, team.state === 'running')

  return h(
    'button',
    { type: 'button', className: 'mc-card mc-team', 'data-state': team.state, onClick: () => onOpen(team.id) },
    h(
      'div',
      { className: 'mc-team-top' },
      h(StatePill, { state: team.state }),
      team.phase !== STATE_LABEL[team.state] ? h('span', { className: 'mc-team-phase' }, trPhase(team.phase)) : null,
      h('span', { className: 'mc-grow' }),
      h('span', { className: 'mc-faint' }, ago(team.last_activity_at))
    ),
    h('div', { className: 'mc-team-title' }, team.goal || team.title),
    h(Segments, { nodes: team.nodes }),
    h(
      'div',
      { className: 'mc-team-foot' },
      h(
        'span',
        { className: 'mc-stack' },
        assignees.slice(0, 5).map(a => h(Avatar, { key: a, name: a, size: 20, ring: running.some(n => n.assignee === a) ? 'live' : undefined }))
      ),
      running.length
        ? h('span', { className: 'mc-team-now' }, tr('{0} working · {1}', running.map(n => workersByName[n.assignee] ? workerLabel(workersByName[n.assignee]) : n.assignee).join(', '), elapsed(Math.min(...running.map(n => n.run_started_at || n.started_at || Date.now() / 1000)))))
        : team.result_preview
          ? h('span', { className: 'mc-team-now mc-ellipsis' }, team.result_preview)
          : h('span', { className: 'mc-team-now' }, tr('{0}/{1} cards done', team.progress.done, team.progress.total)),
      h('span', { className: 'mc-grow' }),
      team.message_count
        ? h('span', { className: 'mc-faint mc-inline' }, h(Codicon, { name: 'comment-discussion', size: '0.75rem' }), team.message_count)
        : null
    )
  )
}

function WorkerRow({ worker, onOpenTeam, teamsByTask }) {
  const cur = worker.current
  const live = cur && (cur.status === 'running' || cur.status === 'review')
  const team = cur ? teamsByTask[cur.task_id] : null
  useTick(10_000, Boolean(live))

  return h(
    'div',
    { className: 'mc-wrow', 'data-live': live || undefined },
    h(Avatar, { name: worker.name, size: 30, ring: live ? 'live' : cur?.status === 'blocked' ? 'warn' : undefined }),
    h(
      'div',
      { className: 'mc-wrow-text' },
      h('div', { className: 'mc-wrow-name' }, workerLabel(worker), live ? h(Dot, { status: 'running', pulse: true }) : null),
      h(
        'div',
        { className: 'mc-wrow-sub' },
        cur
          ? h(
              team ? 'button' : 'span',
              team ? { type: 'button', className: 'mc-link', onClick: () => onOpenTeam(team.id) } : null,
              tr('{0}: {1}', tr(STATUS_LABEL[cur.status] || cur.status), cur.title),
              live ? ` · ${elapsed(cur.started_at)}` : ''
            )
          : worker.last
            ? tr('Idle · finished {0}', ago(worker.last.completed_at))
            : tr('Idle · ready for work')
      )
    )
  )
}

function Home({ overview, onOpenTeam, onNewWorkspace, onEditWorkspace, onNewChat }) {
  const [filter, setFilter] = useState(() => storage?.get('teamFilter', 'all') || 'all')
  const { stats, teams, workers } = overview
  const workersByName = Object.fromEntries(workers.map(w => [w.name, w]))
  const teamsByTask = {}

  for (const t of teams) {
    for (const n of t.nodes) {
      teamsByTask[n.id] = t
    }
  }

  const shown = teams.filter(t => (filter === 'live' ? t.state !== 'done' : filter === 'done' ? t.state === 'done' : true))
  const busy = workers.filter(w => w.current && (w.current.status === 'running' || w.current.status === 'review')).length
  const sub =
    stats.running + stats.queued > 0
      ? tr(stats.running + stats.queued === 1 ? '{0} team in flight · {1} of {2} workers busy' : '{0} teams in flight · {1} of {2} workers busy', stats.running + stats.queued, busy, workers.length)
      : workers.length
        ? tr(workers.length === 1 ? 'All quiet. {0} worker standing by.' : 'All quiet. {0} workers standing by.', workers.length)
        : tr('No workers yet — onboard one to get started.')

  return h(
    Fragment,
    null,
    h(
      'section',
      { className: 'mc-hero' },
      h('div', { className: 'mc-greet' }, tr('{0}, {1}.', greeting(), titleCase(overview.human))),
      h('div', { className: 'mc-sub' }, sub),
      h(WorkspaceBanner, { onEdit: onEditWorkspace, overview }),
      h(Composer, { key: overview.board, onLaunched: onOpenTeam, overview }),
      h(
        'div',
        { className: 'mc-suggest' },
        SUGGESTIONS.map(s =>
          h(
            'button',
            {
              key: s.label,
              type: 'button',
              className: 'mc-suggestion',
              onClick: () => {
                $draft.set(tr(s.goal))
                storage?.set('draft', tr(s.goal))
              }
            },
            h(Codicon, { name: s.icon, size: '0.85rem' }),
            tr(s.label)
          )
        )
      )
    ),
    h(
      'section',
      { className: 'mc-stats' },
      h(Stat, { icon: 'pulse', label: tr('Teams live'), tone: stats.running ? 'live' : undefined, value: stats.running + stats.queued }),
      h(Stat, { icon: 'person', label: tr('Workers busy'), tone: busy ? 'live' : undefined, value: `${busy}/${workers.length}` }),
      h(Stat, { icon: 'check-all', label: tr('Delivered · 24h'), tone: stats.delivered_24h ? 'good' : undefined, value: stats.delivered_24h }),
      h(Stat, { icon: 'warning', label: tr('Need attention'), tone: stats.blocked ? 'warn' : undefined, value: stats.blocked })
    ),
    h(
      'div',
      { className: 'mc-columns' },
      h(
        'section',
        { className: 'mc-col-main' },
        h(
          SectionHead,
          { count: shown.length, title: tr('Teams') },
          h(Button, { onClick: onNewWorkspace, size: 'xs', variant: 'ghost' }, h(Codicon, { name: 'add', size: '0.75rem' }), tr('New workspace')),
          h(SegmentedControl, {
            onChange: v => {
              setFilter(v)
              storage?.set('teamFilter', v)
            },
            options: [
              { id: 'all', label: tr('All') },
              { id: 'live', label: tr('In flight') },
              { id: 'done', label: tr('Delivered') }
            ],
            sizing: 'content',
            value: filter
          })
        ),
        shown.length
          ? h(
              'div',
              { className: 'mc-team-list' },
              shown.map(t => h(TeamCard, { key: t.id, onOpen: onOpenTeam, team: t, workersByName }))
            )
          : h(
              Empty,
              { icon: 'organization', title: filter === 'all' ? tr('No teams on this board yet') : tr('Nothing here') },
              filter === 'all' ? tr('Give the crew a goal above — it shows up here live.') : null
            )
      ),
      h(
        'aside',
        { className: 'mc-col-side' },
        h(ServerCard, null),
        h(
          SectionHead,
          { count: workers.length, title: tr('Workers') },
          h(Button, { onClick: () => $view.set('workers'), size: 'xs', variant: 'ghost' }, tr('Manage'))
        ),
        h(
          'div',
          { className: 'mc-card mc-rail' },
          workers.length
            ? workers.map(w => h(WorkerRow, { key: w.name, onOpenTeam, teamsByTask, worker: w }))
            : h(Empty, { icon: 'person-add', title: tr('No workers'), action: h(Button, { onClick: () => $view.set('workers'), size: 'sm' }, tr('Onboard a worker')) })
        )
      )
    )
  )
}

// ── team detail ──────────────────────────────────────────────────────────────

function NodeCard({ node, selected, onSelect }) {
  const live = node.status === 'running' || node.status === 'review'
  useTick(5_000, live)

  return h(
    'button',
    { type: 'button', className: 'mc-node', 'data-tone': tone(node.status), 'data-selected': selected || undefined, onClick: () => onSelect(node.id) },
    h(
      'div',
      { className: 'mc-node-head' },
      h(Avatar, { name: node.assignee, size: 22, ring: live ? 'live' : undefined }),
      h('span', { className: 'mc-node-who' }, node.assignee || tr('unassigned')),
      h('span', { className: 'mc-grow' }),
      h(Pill, { status: node.status })
    ),
    h('div', { className: 'mc-node-title' }, node.title),
    node.summary
      ? h('div', { className: 'mc-node-sum' }, node.summary)
      : node.last_error
        ? h('div', { className: 'mc-node-sum mc-error-text' }, node.last_error)
        : null,
    h(
      'div',
      { className: 'mc-node-meta' },
      live
        ? tr('Working · {0}', elapsed(node.run_started_at || node.started_at))
        : node.status === 'done'
          ? tr('Done in {0}', elapsed(node.started_at, node.completed_at) || '—')
          : node.status === 'blocked'
            ? tr('Blocked — open for details')
            : tr('Waiting on upstream')
    )
  )
}

function Pipeline({ team, selectedId, onSelect }) {
  const workers = team.nodes.filter(n => n.role === 'worker')
  const verifier = team.nodes.find(n => n.role === 'verifier')
  const synth = team.nodes.find(n => n.role === 'synthesizer')
  const col = (label, nodes) =>
    h(
      'div',
      { className: 'mc-pipe-col' },
      h('div', { className: 'mc-pipe-label' }, label),
      nodes.filter(Boolean).map(n => h(NodeCard, { key: n.id, node: n, onSelect, selected: selectedId === n.id }))
    )
  const arrow = done => h('div', { className: 'mc-pipe-arrow', 'data-done': done || undefined }, h('span', null), h(Codicon, { name: 'chevron-right', size: '0.9rem' }))

  return h(
    'div',
    { className: 'mc-pipe' },
    col(tr('Workers · {0}/{1}', workers.filter(w => w.status === 'done').length, workers.length), workers),
    arrow(workers.every(w => w.status === 'done')),
    col(tr('Verifier'), [verifier]),
    arrow(verifier?.status === 'done'),
    col(tr('Synthesizer'), [synth])
  )
}

function NodeDetail({ team, node, board, onMessage }) {
  const live = node.status === 'running' || node.status === 'review'
  const [showLog, setShowLog] = useState(false)
  const logRef = useRef(null)

  const log = useQuery({
    enabled: showLog,
    queryKey: [...KEY, 'log', board, node.id],
    queryFn: () => api(`/tasks/${encodeURIComponent(node.id)}/log${q(board)}`),
    refetchInterval: live ? 3_000 : false
  })

  useEffect(() => {
    if (logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight
    }
  }, [log.data?.content])

  const run = node.run

  return h(
    'div',
    { className: 'mc-card mc-detail' },
    h(
      'div',
      { className: 'mc-detail-head' },
      h(Avatar, { name: node.assignee, size: 28 }),
      h(
        'div',
        { className: 'mc-grow' },
        h('div', { className: 'mc-detail-title' }, node.title),
        h('div', { className: 'mc-faint' }, `${tr(ROLE_LABEL[node.role])} · ${node.assignee} · ${node.id}`)
      ),
      h(Pill, { status: node.status }),
      h(Button, { onClick: () => onMessage(node), size: 'xs', variant: 'ghost' }, h(Codicon, { name: 'comment', size: '0.8rem' }), tr('Message'))
    ),
    node.summary ? h('div', { className: 'mc-block' }, h('div', { className: 'mc-block-label' }, tr('Handoff')), h(Markdown, { text: node.summary })) : null,
    run?.metadata && Object.keys(run.metadata).length
      ? h(
          'details',
          { className: 'mc-block mc-details' },
          h('summary', { className: 'mc-block-label' }, tr('Structured result')),
          h(Value, { value: run.metadata })
        )
      : null,
    run?.error || node.last_error
      ? h('div', { className: 'mc-block' }, h('div', { className: 'mc-block-label' }, tr('Error')), h('pre', { className: 'mc-pre mc-error-text' }, run?.error || node.last_error))
      : null,
    h(
      'details',
      { className: 'mc-block mc-details' },
      h('summary', { className: 'mc-block-label' }, tr('Brief')),
      h(Markdown, { text: node.brief || node.title })
    ),
    node.artifacts?.length
      ? h(
          'div',
          { className: 'mc-block' },
          h('div', { className: 'mc-block-label' }, tr('Artifacts')),
          h('div', { className: 'mc-artifacts' }, node.artifacts.map(a => h('span', { key: a.id, className: 'mc-artifact' }, h(Codicon, { name: 'file', size: '0.8rem' }), a.filename)))
        )
      : null,
    h(SessionView, { board, key: node.id, task: { ...node, assignee: node.assignee } }),
    h(
      'div',
      { className: 'mc-block' },
      h(
        'div',
        { className: 'mc-block-label mc-row' },
        tr('Raw worker log'),
        h('span', { className: 'mc-grow' }),
        h(Switch, { 'aria-label': tr('Show worker log'), checked: showLog, onCheckedChange: setShowLog })
      ),
      showLog
        ? log.isLoading
          ? h(Skeleton, { style: { height: 120 } })
          : log.error
            ? h('div', { className: 'mc-faint' }, errText(log.error))
            : log.data?.exists
              ? h('pre', { className: 'mc-pre mc-log', ref: logRef }, log.data.content.trim() || tr('(empty)'))
              : h('div', { className: 'mc-faint' }, tr('No log yet — the card has not been picked up.'))
        : null
    )
  )
}

function Final({ final }) {
  const doc = final.artifacts.find(a => a.content)

  return h(
    'section',
    { className: 'mc-card mc-final' },
    h(
      'div',
      { className: 'mc-final-head' },
      h(Codicon, { name: 'verified-filled', size: '1rem' }),
      h('span', null, tr('Deliverable')),
      h('span', { className: 'mc-grow' }),
      doc ? h(CopyButton, { label: tr('Copy'), showLabel: true, text: doc.content, buttonSize: 'xs', buttonVariant: 'ghost' }) : null
    ),
    final.summary ? h('div', { className: 'mc-final-summary' }, final.summary) : null,
    doc ? h('div', { className: 'mc-final-doc' }, h('div', { className: 'mc-faint mc-inline' }, h(Codicon, { name: 'file', size: '0.75rem' }), doc.filename), h(Markdown, { text: doc.content })) : null,
    final.artifacts.filter(a => !a.content).length
      ? h('div', { className: 'mc-artifacts' }, final.artifacts.filter(a => !a.content).map(a => h('span', { key: a.id, className: 'mc-artifact' }, h(Codicon, { name: 'file', size: '0.8rem' }), a.filename)))
      : null
  )
}

function ThreadEntry({ entry, human, nodesById }) {
  const me = entry.author === human
  const target = entry.to ? nodesById[entry.to] : null
  const toLabel = target ? h('span', { className: 'mc-to' }, `→ ${target.assignee}`) : null

  if (entry.kind === 'blackboard') {
    const isTopology = entry.key === 'topology'

    return h(
      'div',
      { className: 'mc-bb' },
      h(Avatar, { name: entry.author, size: 22 }),
      h(
        'div',
        { className: 'mc-bb-body' },
        h(
          'div',
          { className: 'mc-msg-meta' },
          h('b', null, entry.author),
          h('span', null, isTopology ? tr('set up the team') : tr('posted')),
          isTopology ? null : h('code', { className: 'mc-key' }, entry.key),
          h('span', { className: 'mc-grow' }),
          h('span', { className: 'mc-faint' }, ago(entry.created_at))
        ),
        isTopology
          ? null
          : h(
              'details',
              { className: 'mc-bb-value', open: entry.key === 'verification' || entry.key === 'synthesis' },
              h('summary', null, tr('Show handoff')),
              h(Value, { value: entry.value })
            )
      )
    )
  }

  let structured = null
  const trimmed = (entry.body || '').trim()

  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      structured = JSON.parse(trimmed)
    } catch {
      structured = null
    }
  }

  return h(
    'div',
    { className: 'mc-msg', 'data-me': me || undefined },
    me ? null : h(Avatar, { name: entry.author, size: 22 }),
    h(
      'div',
      { className: 'mc-msg-col' },
      h('div', { className: 'mc-msg-meta' }, h('b', null, me ? tr('You') : entry.author), toLabel, h('span', { className: 'mc-faint' }, ago(entry.created_at))),
      h('div', { className: 'mc-bubble' }, structured && typeof structured === 'object' ? h(Value, { value: structured }) : h(Markdown, { text: entry.body }))
    )
  )
}

function Thread({ team, board, to, setTo }) {
  const qc = useQueryClient()
  const [text, setText] = useDraft(`team:${team.id}`)
  const listRef = useRef(null)
  const nodesById = Object.fromEntries(team.nodes.map(n => [n.id, n]))
  const count = team.thread.length

  useEffect(() => {
    const el = listRef.current

    if (el) {
      el.scrollTop = el.scrollHeight
    }
  }, [count])

  const send = useMutation({
    mutationFn: () => api(`/teams/${encodeURIComponent(team.id)}/messages${q(board)}`, { method: 'POST', body: { body: text, to: to || null } }),
    onSuccess: () => {
      setText('')
      void qc.invalidateQueries({ queryKey: [...KEY, 'team', board, team.id] })
    },
    onError: err => host.notify({ kind: 'error', message: errText(err) })
  })

  return h(
    'section',
    { className: 'mc-card mc-thread' },
    h(
      'div',
      { className: 'mc-thread-head' },
      h(Codicon, { name: 'comment-discussion', size: '0.9rem' }),
      h('span', null, tr('Team thread')),
      h('span', { className: 'mc-count' }, count),
      h('span', { className: 'mc-grow' }),
      h(Tip, { label: tr('Workers post findings to the root card; verifier and synthesizer read it. Messages you send land on the same card.') }, h(Codicon, { name: 'info', size: '0.8rem', className: 'mc-faint' }))
    ),
    h(
      'div',
      { className: 'mc-thread-list', ref: listRef },
      count
        ? team.thread.map(e => h(ThreadEntry, { key: e.id, entry: e, human: team.human, nodesById }))
        : h(Empty, { icon: 'comment-discussion', title: tr('Quiet so far') }, tr('Workers post their findings here as they go.'))
    ),
    h(
      'div',
      { className: 'mc-thread-compose' },
      h(
        Select,
        { value: to || 'team', onValueChange: v => setTo(v === 'team' ? null : v) },
        h(SelectTrigger, { className: 'mc-select mc-select-sm', 'aria-label': tr('Recipient') }, h(SelectValue, null)),
        h(
          SelectContent,
          null,
          h(SelectItem, { value: 'team' }, tr('Whole team')),
          team.nodes.map(n => h(SelectItem, { key: n.id, value: n.id }, `${n.assignee} · ${tr(ROLE_LABEL[n.role])}`))
        )
      ),
      h(
        'div',
        { className: 'mc-thread-input' },
        h(Textarea, {
          'aria-label': tr('Message the team'),
          onChange: e => setText(e.target.value),
          onKeyDown: e => {
            if (isSubmitEnter(e) && !e.shiftKey) {
              e.preventDefault()

              if (text.trim() && !send.isPending) {
                send.mutate()
              }
            }
          },
          placeholder: to ? tr('Message {0}…', nodesById[to]?.assignee || tr('worker')) : tr('Message the whole team…'),
          rows: 2,
          value: text
        }),
        h(
          Button,
          { 'aria-label': tr('Send'), disabled: !text.trim() || send.isPending, onClick: () => send.mutate(), size: 'icon-xs' },
          send.isPending ? h(GlyphSpinner, { ariaLabel: tr('sending') }) : h(Codicon, { name: 'send', size: '0.8rem' })
        )
      )
    )
  )
}

function TeamDetail({ board, id, onBack }) {
  const { data: team, error, isLoading } = useTeam(board, id)
  const [selected, setSelected] = useState(null)
  const [to, setTo] = useState(null)
  const kanbanOn = useValue(host.pluginDecisions)?.kanban === true
  useTick(5_000, team?.state === 'running')

  useEffect(() => {
    if (!team || selected) {
      return
    }

    const live = team.nodes.find(n => n.status === 'running' || n.status === 'review' || n.status === 'blocked')

    setSelected((live || team.nodes[team.nodes.length - 1])?.id || null)
  }, [team, selected])

  const back = h(Button, { onClick: onBack, size: 'xs', variant: 'ghost' }, h(Codicon, { name: 'arrow-left', size: '0.8rem' }), tr('Projects'))

  if (error) {
    return h('div', null, back, h('div', { className: 'mc-center' }, h(ErrorState, { title: tr('Could not load this team'), description: errText(error) })))
  }

  if (isLoading || !team) {
    return h('div', null, back, h('div', { className: 'mc-center' }, h(Loader, { type: 'lemniscate-bloom' })))
  }

  const node = team.nodes.find(n => n.id === selected)

  return h(
    'div',
    { className: 'mc-team-detail' },
    h(
      'div',
      { className: 'mc-detail-top' },
      back,
      h('span', { className: 'mc-grow' }),
      h(
        Button,
        {
          onClick: () => host.navigate(kanbanOn ? '/kanban' : '/capabilities?tab=plugins'),
          size: 'xs',
          variant: 'ghost'
        },
        h(Codicon, { name: 'project', size: '0.8rem' }),
        kanbanOn ? tr('Open in Kanban') : tr('Enable Kanban for deep detail')
      )
    ),
    h(
      'header',
      { className: 'mc-team-header' },
      h('div', { className: 'mc-team-header-row' }, h(StatePill, { state: team.state }), team.phase !== STATE_LABEL[team.state] ? h('span', { className: 'mc-team-phase' }, trPhase(team.phase)) : null, h('span', { className: 'mc-faint' }, tr('· started {0} · {1}', ago(team.created_at), team.board))),
      h('h1', { className: 'mc-team-goal' }, team.goal || team.title),
      h(Segments, { nodes: team.nodes })
    ),
    h(
      'div',
      { className: 'mc-detail-grid' },
      h(
        'div',
        { className: 'mc-detail-main' },
        h(Pipeline, { onSelect: setSelected, selectedId: selected, team }),
        team.final ? h(Final, { final: team.final }) : null,
        node
          ? h(NodeDetail, {
              board,
              key: node.id,
              node,
              onMessage: n => setTo(n.id),
              team
            })
          : null
      ),
      h('div', { className: 'mc-detail-side' }, h(Thread, { board, setTo, team, to }))
    )
  )
}

// ── workers view ─────────────────────────────────────────────────────────────

const PACKS = [
  { id: 'email', label: 'Email', icon: 'mail', skills: ['gmail-email-management', 'email-inbox-triage', 'gmail-document-retrieval', 'himalaya'] },
  { id: 'gdocs', label: 'Google Docs', icon: 'file-text', skills: ['google-doc-editing', 'google-workspace'] },
  { id: 'research', label: 'Research', icon: 'search', skills: ['arxiv', 'grounded-citations', 'paper-notebook'] },
  { id: 'office', label: 'Office files', icon: 'files', skills: ['docx', 'pdf', 'pptx', 'microsoft-office', 'ocr-and-documents'] },
  { id: 'code', label: 'Code', icon: 'code', skills: ['github', 'systematic-debugging', 'code-review', 'plan'] },
  { id: 'writing', label: 'Writing', icon: 'edit', skills: ['humanizer', 'deck-voice'] }
]

function PackChips({ available, selected, onChange }) {
  const have = new Set(available)

  return h(
    'div',
    { className: 'mc-packs' },
    PACKS.map(pack => {
      const skills = pack.skills.filter(s => have.has(s))

      if (!skills.length) {
        return null
      }

      const on = skills.every(s => selected.includes(s))

      return h(
        Tip,
        { key: pack.id, label: skills.join(', ') },
        h(
          'button',
          {
            type: 'button',
            className: 'mc-chip mc-chip-ghost',
            'data-on': on,
            onClick: () => onChange(on ? selected.filter(s => !skills.includes(s)) : [...new Set([...selected, ...skills])])
          },
          h(Codicon, { name: pack.icon, size: '0.8rem' }),
          h('span', null, tr(pack.label))
        )
      )
    })
  )
}

function SkillChecklist({ skills, selected, onChange, loading }) {
  const [search, setSearch] = useState('')
  const [pinned] = useState(() => new Set(selected))
  const term = search.trim().toLowerCase()
  const list = [...(skills || [])].sort((a, b) => (pinned.has(b.name) ? 1 : 0) - (pinned.has(a.name) ? 1 : 0)).filter(s => s.enabled !== false && (!term || `${s.name} ${s.description} ${s.category}`.toLowerCase().includes(term)))
  const toggle = name => onChange(selected.includes(name) ? selected.filter(s => s !== name) : [...selected, name])

  return h(
    'div',
    { className: 'mc-checklist' },
    h(SearchField, { placeholder: tr('Search {0} skills…', skills?.length ?? ''), value: search, onChange: setSearch, variant: 'box' }),
    h(
      'div',
      { className: 'mc-checklist-list' },
      loading
        ? h('div', { className: 'mc-pop-hint' }, h(GlyphSpinner, { ariaLabel: tr('loading') }), tr(' Loading skills…'))
        : list.length === 0
          ? h('div', { className: 'mc-pop-hint' }, tr('No skills match.'))
          : list.map(s =>
              h(
                'label',
                { key: s.name, className: 'mc-skill-row' },
                h(Checkbox, { checked: selected.includes(s.name), onCheckedChange: () => toggle(s.name) }),
                h(
                  'span',
                  { className: 'mc-skill-text' },
                  h('span', { className: 'mc-skill-name' }, s.name, h('span', { className: 'mc-skill-cat' }, s.category)),
                  h('span', { className: 'mc-skill-desc' }, s.description)
                )
              )
            )
    )
  )
}

function OnboardDialog({ open, onClose, templates }) {
  const qc = useQueryClient()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [instructions, setInstructions] = useState('')
  const [template, setTemplate] = useState('')
  const [preload, setPreload] = useState([])
  const tpl = template || (templates.find(t => !/manager/i.test(t.name)) || templates[0])?.name || ''
  const tplInfo = templates.find(t => t.name === tpl)
  const { data: skills, isLoading } = useSkills(open ? tpl : null)
  const slug = name.trim().toLowerCase().replace(/\s+/g, '-')
  const nameOk = /^[a-z0-9][a-z0-9_-]{0,63}$/.test(slug)

  useEffect(() => {
    if (open) {
      setName('')
      setDescription('')
      setInstructions('')
    }
  }, [open])

  useEffect(() => {
    if (open) {
      setPreload(tplInfo?.auto_load || [])
    }
  }, [open, tpl])

  const create = useMutation({
    mutationFn: () =>
      api('/workers', {
        method: 'POST',
        timeoutMs: 60_000,
        body: { auto_load: preload, description, instructions, name: slug, template: tpl || null }
      }),
    onSuccess: data => {
      host.notify({ kind: 'success', message: tr('{0} is onboarded and ready for teams.', data.worker.name) })
      void qc.invalidateQueries({ queryKey: KEY })
      onClose()
    },
    onError: err => host.notify({ kind: 'error', message: errText(err) })
  })

  return h(
    Dialog,
    { open, onOpenChange: v => !v && onClose() },
    h(
      DialogContent,
      { style: { maxWidth: 620 } },
      h(
        DialogHeader,
        null,
        h(DialogTitle, null, tr('Onboard a worker')),
        h(
          DialogDescription,
          null,
          tr('A new Hermes profile cloned from {0}: same model routing, every skill library, shared memory and Google access.', tpl || tr('an existing worker'))
        )
      ),
      h(
        'div',
        { className: 'mc-form' },
        h(
          'div',
          { className: 'mc-form-row' },
          h(
            'label',
            { className: 'mc-field mc-grow' },
            h('span', { className: 'mc-field-label' }, tr('Name')),
            h(Input, { autoFocus: true, onChange: e => setName(e.target.value), placeholder: 'inbox-worker', value: name, 'aria-invalid': name && !nameOk ? true : undefined })
          ),
          templates.length > 1
            ? h(
                'label',
                { className: 'mc-field' },
                h('span', { className: 'mc-field-label' }, tr('Clone setup from')),
                h(
                  Select,
                  { value: tpl, onValueChange: setTemplate },
                  h(SelectTrigger, { className: 'mc-select' }, h(SelectValue, null)),
                  h(SelectContent, null, templates.map(t => h(SelectItem, { key: t.name, value: t.name }, t.name.startsWith('template-') ? tr('{0} · {1} skills', t.name, t.auto_load.length) : t.name)))
                )
              )
            : null
        ),
        name && !nameOk ? h('div', { className: 'mc-error-text mc-small' }, tr('Lowercase letters, digits, - and _ only.')) : null,
        h(
          'label',
          { className: 'mc-field' },
          h('span', { className: 'mc-field-label' }, tr('Role')),
          h(Input, { onChange: e => setDescription(e.target.value), placeholder: tr('Handles email: triages the inbox and drafts replies in my voice.'), value: description })
        ),
        h(
          'label',
          { className: 'mc-field' },
          h('span', { className: 'mc-field-label' }, tr('Standing instructions (optional)')),
          h(Textarea, { onChange: e => setInstructions(e.target.value), placeholder: tr('Never send email without asking. Keep drafts under 120 words.'), rows: 3, value: instructions })
        ),
        h(
          'div',
          { className: 'mc-field' },
          h('span', { className: 'mc-field-label' }, `${tr('Preload skills')}${preload.length ? ` · ${preload.length}` : ''}`),
          h('span', { className: 'mc-small mc-faint' }, tr('Every skill stays available on demand. Preloaded ones are injected into every turn — pick the few this worker lives in.')),
          h(PackChips, { available: (skills || []).map(s => s.name), onChange: setPreload, selected: preload }),
          h(SkillChecklist, { loading: isLoading, onChange: setPreload, selected: preload, skills })
        )
      ),
      h(
        DialogFooter,
        null,
        h(Button, { onClick: onClose, variant: 'ghost' }, tr('Cancel')),
        h(
          Button,
          { disabled: !nameOk || !description.trim() || create.isPending, onClick: () => create.mutate() },
          create.isPending ? h(GlyphSpinner, { ariaLabel: tr('creating') }) : h(Codicon, { name: 'person-add', size: '0.8rem' }),
          create.isPending ? tr('Onboarding…') : tr('Onboard')
        )
      )
    )
  )
}

function SkillsDialog({ worker, onClose }) {
  const qc = useQueryClient()
  const { data: skills, isLoading, error } = useSkills(worker?.name)
  const [preload, setPreload] = useState(worker?.auto_load || [])

  useEffect(() => {
    setPreload(worker?.auto_load || [])
  }, [worker])

  const save = useMutation({
    mutationFn: () => api(`/workers/${encodeURIComponent(worker.name)}/preload`, { method: 'PUT', body: { auto_load: preload } }),
    onSuccess: () => {
      host.notify({ kind: 'success', message: tr('Preloaded skills saved for {0}.', worker.name) })
      void qc.invalidateQueries({ queryKey: KEY })
      onClose()
    },
    onError: err => host.notify({ kind: 'error', message: errText(err) })
  })

  const dirty = JSON.stringify([...preload].sort()) !== JSON.stringify([...(worker?.auto_load || [])].sort())

  return h(
    Dialog,
    { open: Boolean(worker), onOpenChange: v => !v && onClose() },
    worker
      ? h(
          DialogContent,
          { style: { maxWidth: 620 } },
          h(
            DialogHeader,
            null,
            h(DialogTitle, null, tr('{0} · skills', workerLabel(worker))),
            h(
              DialogDescription,
              null,
              tr('{0} skills reachable on demand from {1} libraries. Check the ones to preload into every turn.', skills ? skills.filter(s => s.enabled !== false).length : worker.skill_count, worker.external_dirs.length + 1)
            )
          ),
          error ? h(ErrorState, { title: tr('Could not list skills'), description: errText(error) }) : null,
          h(PackChips, { available: (skills || []).map(s => s.name), onChange: setPreload, selected: preload }),
          h(SkillChecklist, { loading: isLoading, onChange: setPreload, selected: preload, skills }),
          h(
            DialogFooter,
            null,
            h(Button, { onClick: onClose, variant: 'ghost' }, tr('Close')),
            h(Button, { disabled: !dirty || save.isPending, onClick: () => save.mutate() }, save.isPending ? tr('Saving…') : tr('Save preload'))
          )
        )
      : null
  )
}

const PROVIDERS = [
  { id: 'openai', label: 'OpenAI first' },
  { id: 'claude-api', label: 'Claude API first' },
  { id: 'claude-max', label: 'Claude Max subscription' }
]

// Which model route this bot runs on; applies from its next session/card.
function ProviderSelect({ worker }) {
  const qc = useQueryClient()
  const set = useMutation({
    mutationFn: choice => api(`/workers/${encodeURIComponent(worker.name)}/provider`, { method: 'PUT', body: { choice } }),
    onSuccess: (_, choice) => {
      host.notify({ kind: 'success', message: tr('{0} now runs on {1}. Takes effect on its next card or chat turn.', worker.name, tr(PROVIDERS.find(p => p.id === choice)?.label)) })
      void qc.invalidateQueries({ queryKey: KEY })
    },
    onError: err => host.notify({ kind: 'error', message: errText(err) })
  })

  return h(
    'label',
    { className: 'mc-tag mc-provider', title: tr('Model provider · now: {0}', modelLabel(worker)) },
    h(Codicon, { name: 'hubot', size: '0.75rem' }),
    h(
      'select',
      { 'aria-label': tr('Model provider for {0}', worker.name), disabled: set.isPending, onChange: e => set.mutate(e.target.value), value: worker.provider_choice || '' },
      worker.provider_choice ? null : h('option', { value: '' }, modelLabel(worker)),
      PROVIDERS.map(p => h('option', { key: p.id, value: p.id }, tr(p.label)))
    )
  )
}

function WorkerCard({ worker, onSkills, onOffboard }) {
  const cur = worker.current
  const live = cur && (cur.status === 'running' || cur.status === 'review')

  return h(
    'div',
    { className: 'mc-card mc-worker', 'data-live': live || undefined },
    h(
      'div',
      { className: 'mc-worker-head' },
      h(Avatar, { name: worker.name, size: 40, ring: live ? 'live' : undefined }),
      h(
        'div',
        { className: 'mc-grow mc-minw0' },
        h('div', { className: 'mc-worker-name' }, workerLabel(worker)),
        h('div', { className: 'mc-faint mc-ellipsis' }, live ? tr('{0}: {1}', tr(STATUS_LABEL[cur.status]), cur.title) : cur ? tr('{0}: {1}', tr(STATUS_LABEL[cur.status]), cur.title) : worker.last ? tr('Idle · last done {0}', ago(worker.last.completed_at)) : tr('Idle'))
      ),
      live ? h(Dot, { status: 'running', pulse: true }) : null
    ),
    h('p', { className: 'mc-worker-desc' }, worker.description || h('span', { className: 'mc-faint' }, tr('No role description yet.'))),
    h(
      'div',
      { className: 'mc-tags' },
      h(ProviderSelect, { worker }),
      h('span', { className: 'mc-tag' }, h(Codicon, { name: 'library', size: '0.75rem' }), tr('{0} skills', worker.skill_count)),
      worker.shared_memory ? h(Tip, { label: tr('Reads and writes the shared Hermes memory') }, h('span', { className: 'mc-tag' }, h(Codicon, { name: 'database', size: '0.75rem' }), tr('Memory'))) : null,
      worker.google_linked ? h(Tip, { label: tr('Uses your Google token (Gmail, Docs, Calendar)') }, h('span', { className: 'mc-tag' }, h(Codicon, { name: 'key', size: '0.75rem' }), 'Google')) : null,
      h('span', { className: 'mc-tag' }, h(Codicon, { name: 'check', size: '0.75rem' }), tr('{0} done', worker.done))
    ),
    worker.auto_load.length
      ? h('div', { className: 'mc-preloaded' }, h('span', { className: 'mc-faint mc-small' }, tr('Preloaded')), worker.auto_load.map(s => h('code', { key: s, className: 'mc-key' }, s)))
      : null,
    h(
      'div',
      { className: 'mc-worker-actions' },
      h(Button, { onClick: () => onSkills(worker), size: 'xs', variant: 'outline' }, h(Codicon, { name: 'library', size: '0.75rem' }), tr('Skills')),
      worker.onboarded
        ? h(Button, { onClick: () => onOffboard(worker), size: 'xs', variant: 'ghost' }, h(Codicon, { name: 'trash', size: '0.75rem' }), tr('Offboard'))
        : null
    )
  )
}

function WorkersView({ overview }) {
  const qc = useQueryClient()
  const [onboarding, setOnboarding] = useState(false)
  const [skillsFor, setSkillsFor] = useState(null)
  const [offboard, setOffboard] = useState(null)
  const templates = overview.templates || []

  return h(
    Fragment,
    null,
    h(
      'section',
      { className: 'mc-workers-intro' },
      h('h1', { className: 'mc-h1' }, tr('Workers')),
      h('p', { className: 'mc-sub mc-left' }, tr('Each worker is a Hermes profile with the full skill library, shared memory and your Google access. Teams pull from this roster.')),
      h(Button, { onClick: () => setOnboarding(true) }, h(Codicon, { name: 'person-add', size: '0.85rem' }), tr('Onboard worker'))
    ),
    overview.workers.length
      ? h(
          'div',
          { className: 'mc-wgrid' },
          overview.workers.map(w => h(WorkerCard, { key: w.name, onOffboard: setOffboard, onSkills: setSkillsFor, worker: w }))
        )
      : h(Empty, { icon: 'person-add', title: tr('No workers yet') }, tr('Onboard one to start spawning teams.')),
    h(OnboardDialog, { onClose: () => setOnboarding(false), open: onboarding, templates }),
    h(SkillsDialog, { onClose: () => setSkillsFor(null), worker: skillsFor }),
    h(ConfirmDialog, {
      confirmLabel: tr('Offboard'),
      busyLabel: tr('Offboarding…'),
      description: offboard ? tr('This deletes the {0} profile (its sessions and private files). Shared memory and your Google token are untouched.', offboard.name) : '',
      destructive: true,
      onClose: () => setOffboard(null),
      onConfirm: async () => {
        try {
          await host.deleteProfile(offboard.name)
          host.notify({ kind: 'success', message: tr('{0} offboarded.', offboard.name) })
        } catch (err) {
          host.notify({ kind: 'error', message: errText(err) })
        }

        void qc.invalidateQueries({ queryKey: KEY })
      },
      open: Boolean(offboard),
      title: offboard ? tr('Offboard {0}?', offboard.name) : ''
    })
  )
}

// ── workspaces ───────────────────────────────────────────────────────────────

const MODE_META = {
  coding: { icon: 'code', label: 'Coding', blurb: 'A GitHub repo. Every worker gets its own git worktree and branch; you review diffs and open PRs.' },
  work: { icon: 'briefcase', label: 'Work', blurb: 'Email, calendar, Docs, papers and office files. The crew comes preloaded with work skills.' }
}

const $codeBranch = atom(null)

function useLibrary(enabled = true) {
  return useQuery({ enabled, queryKey: [...KEY, 'library'], queryFn: () => api('/skills/library'), staleTime: 60_000 })
}

function switchWorkspace(slug) {
  $chatId.set(null)
  $board.set(slug)
  storage?.set('board', slug)
  $teamId.set(null)
  $codeBranch.set(null)

  if ($view.get() === 'code') {
    $view.set('home')
  }
}

const plain = t => String(t || '').replace(/\*\*|__|`+|^#+\s*|^>\s*/gm, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')

const tildify = p => (p || '').replace(/^\/Users\/[^/]+/, '~')

function WorkspaceSwitcher({ overview, onNew }) {
  const spaces = overview.workspaces || []

  return h(
    Select,
    { value: overview.board, onValueChange: v => (v === '__new__' ? onNew() : openProject(v, $view.get() === 'code' ? 'chat' : $view.get())) },
    h(
      SelectTrigger,
      { className: 'mc-select mc-select-sm mc-ws-trigger', 'aria-label': tr('Workspace') },
      h(SelectValue, null)
    ),
    h(
      SelectContent,
      null,
      spaces.map(w =>
        h(
          SelectItem,
          { key: w.slug, value: w.slug },
          h(
            'span',
            { className: 'mc-ws-item' },
            h(Codicon, { name: w.mode ? MODE_META[w.mode].icon : 'project', size: '0.8rem' }),
            w.name,
            w.mode ? h('span', { className: 'mc-ws-mode' }, tr(MODE_META[w.mode].label)) : null
          )
        )
      ),
      h(SelectItem, { value: '__new__' }, h('span', { className: 'mc-ws-item' }, h(Codicon, { name: 'add', size: '0.8rem' }), tr('New workspace…')))
    )
  )
}

const crewDefaults = workers => {
  const d = defaultRoles(workers)

  return { synthesizer: d.synthesizer, verifier: d.verifier, workers: d.crew }
}

function CrewEditor({ workers, crew, onChange }) {
  const roles = { ...crewDefaults(workers), ...(crew || {}) }
  const set = patch => onChange({ ...roles, ...patch })

  return h(
    'div',
    { className: 'mc-field' },
    h('span', { className: 'mc-field-label' }, tr('Crew')),
    h(
      'div',
      { className: 'mc-packs' },
      workers
        .filter(w => w.name !== roles.verifier && w.name !== roles.synthesizer)
        .map(w =>
          h(CrewChip, {
            key: w.name,
            on: roles.workers.includes(w.name),
            onToggle: () => set({ workers: roles.workers.includes(w.name) ? roles.workers.filter(n => n !== w.name) : [...roles.workers, w.name] }),
            worker: w
          })
        )
    ),
    h(
      'div',
      { className: 'mc-form-row' },
      h(RolePicker, { label: tr('Verifier'), value: roles.verifier, onChange: v => set({ verifier: v }), workers }),
      h(RolePicker, { label: tr('Synthesizer'), value: roles.synthesizer, onChange: v => set({ synthesizer: v }), workers })
    )
  )
}

function SkillsField({ value, onChange, library, loading, label = tr('Skills preloaded on every card') }) {
  const packs = library?.packs || {}

  return h(
    'div',
    { className: 'mc-field' },
    h('span', { className: 'mc-field-label' }, `${label}${value.length ? ` · ${value.length}` : ''}`),
    h(
      'div',
      { className: 'mc-packs' },
      Object.entries(packs).map(([id, names]) => {
        const on = names.length > 0 && names.every(n => value.includes(n))

        return h(
          Tip,
          { key: id, label: names.join(', ') },
          h(
            'button',
            {
              type: 'button',
              className: 'mc-chip mc-chip-ghost',
              'data-on': on,
              onClick: () => onChange(on ? value.filter(n => !names.includes(n)) : [...new Set([...value, ...names])])
            },
            h(Codicon, { name: MODE_META[id]?.icon || 'library', size: '0.8rem' }),
            tr('{0} pack', tr(MODE_META[id]?.label || id))
          )
        )
      })
    ),
    h(SkillChecklist, { key: loading ? 'l' : 'r', loading, onChange, selected: value, skills: library?.skills })
  )
}

function NewWorkspaceDialog({ open, onClose, overview }) {
  const qc = useQueryClient()
  const workers = overview.workers
  const [mode, setMode] = useState('work')
  const [name, setName] = useState('')
  const [repo, setRepo] = useState('')
  const [manual, setManual] = useState('')
  const [search, setSearch] = useState('')
  const [skills, setSkills] = useState(null)
  const [crew, setCrew] = useState(() => crewDefaults(workers))
  const defaultManager = (workers.find(w => w.name === 'manager') || workers.find(isManager))?.name || ''
  const [manager, setManager] = useState(defaultManager)
  const [folder, setFolder] = useState('')
  const library = useLibrary(open)

  const repos = useQuery({
    enabled: open && mode === 'coding',
    queryKey: [...KEY, 'repos'],
    queryFn: () => api('/repos', { timeoutMs: 60_000 }),
    staleTime: 300_000
  })

  const chosenSkills = skills ?? library.data?.packs?.[mode] ?? []

  useEffect(() => {
    if (open) {
      setName('')
      setRepo('')
      setManual('')
      setSearch('')
      setSkills(null)
      setFolder('')
      setManager(defaultManager)
      setCrew(crewDefaults(workers.filter(w => w.name !== defaultManager)))
    }
  }, [open])

  useEffect(() => setSkills(null), [mode])

  const repoRef = manual.trim() || repo
  const filtered = (repos.data?.repos || []).filter(r => !search || r.name.toLowerCase().includes(search.toLowerCase()))

  const create = useMutation({
    mutationFn: () =>
      api('/workspaces', {
        method: 'POST',
        timeoutMs: 660_000,
        body: { crew: { ...crew, workers: crew.workers.filter(n => n !== manager) }, folder: mode === 'work' && folder.trim() ? folder.trim() : null, manager: manager || null, mode, name: name.trim(), repo: mode === 'coding' ? repoRef : null, skills: chosenSkills }
      }),
    onSuccess: data => {
      host.notify({ kind: 'success', message: tr('Project {0} is ready.', data.workspace.name) })
      void qc.invalidateQueries({ queryKey: KEY })
      openProject(data.workspace.slug)
      onClose()
    },
    onError: err => host.notify({ kind: 'error', message: errText(err) })
  })

  const canCreate = Boolean(mode === 'work' ? name.trim() : repoRef) && crew.workers.length > 0 && !create.isPending

  return h(
    Dialog,
    { open, onOpenChange: v => !v && onClose() },
    h(
      DialogContent,
      { style: { maxWidth: 680 } },
      h(DialogHeader, null, h(DialogTitle, null, tr('New project')), h(DialogDescription, null, tr('A project is a folder or repo, a crew with preloaded skills, and a manager you talk to.'))),
      h(
        'div',
        { className: 'mc-form mc-form-scroll' },
        h(
          'div',
          { className: 'mc-mode-cards' },
          Object.entries(MODE_META).map(([id, m]) =>
            h(
              'button',
              { key: id, type: 'button', className: 'mc-mode-card', 'data-on': mode === id, onClick: () => setMode(id) },
              h('span', { className: 'mc-mode-card-head' }, h(Codicon, { name: m.icon, size: '0.95rem' }), tr(m.label)),
              h('span', { className: 'mc-mode-card-body' }, tr(m.blurb))
            )
          )
        ),
        mode === 'coding'
          ? h(
              'div',
              { className: 'mc-field' },
              h('span', { className: 'mc-field-label' }, tr('Repository')),
              h(SearchField, { placeholder: repos.data ? tr("Search {0}'s repos…", repos.data.owner) : tr('Loading repos…'), value: search, onChange: setSearch, variant: 'box' }),
              h(
                'div',
                { className: 'mc-checklist-list mc-repo-list' },
                repos.isLoading
                  ? h('div', { className: 'mc-pop-hint' }, h(GlyphSpinner, { ariaLabel: tr('loading') }), tr(' Listing GitHub repos…'))
                  : repos.error
                    ? h('div', { className: 'mc-pop-hint' }, errText(repos.error))
                    : filtered.map(r =>
                        h(
                          'button',
                          {
                            key: r.name,
                            type: 'button',
                            className: 'mc-repo-row',
                            'data-on': (!manual.trim() && repo === r.name) || undefined,
                            onClick: () => {
                              setRepo(r.name)
                              setManual('')
                            }
                          },
                          h(Codicon, { name: r.isPrivate ? 'lock' : 'repo', size: '0.8rem' }),
                          h('span', { className: 'mc-repo-name' }, r.name),
                          r.local_path ? h('span', { className: 'mc-tag' }, tr('cloned')) : null,
                          h('span', { className: 'mc-grow mc-ellipsis mc-faint' }, r.description || ''),
                          h('span', { className: 'mc-faint' }, r.updatedAt ? ago(Date.parse(r.updatedAt) / 1000) : '')
                        )
                      )
              ),
              h(Input, { 'aria-label': tr('Repository URL or path'), onChange: e => setManual(e.target.value), placeholder: tr('…or paste a GitHub URL or a local path (e.g. ~/hermes-portal/var/coding-demo)'), value: manual }),
              h('span', { className: 'mc-small mc-faint' }, tr('Remote repos clone to {0}/<name>. A Hermes project binds the repo to the board, so every card runs in .worktrees/<task> on its own branch.', tildify(repos.data?.code_root) || '~/code'))
            )
          : null,
        h(
          'label',
          { className: 'mc-field' },
          h('span', { className: 'mc-field-label' }, mode === 'coding' ? tr('Name (defaults to the repo)') : tr('Name')),
          h(Input, { 'aria-label': tr('Workspace name'), onChange: e => setName(e.target.value), placeholder: mode === 'coding' ? tr('Coding Demo') : tr('Research & admin'), value: name })
        ),
        mode === 'work'
          ? h(
              'label',
              { className: 'mc-field' },
              h('span', { className: 'mc-field-label' }, tr('Folder (optional)')),
              h(Input, { 'aria-label': tr('Project folder'), onChange: e => setFolder(e.target.value), placeholder: '~/Documents/Academics/CS161', value: folder }),
              h('span', { className: 'mc-small mc-faint' }, tr('The manager works from this folder and points the crew at its files.'))
            )
          : null,
        h(ManagerPicker, { onChange: v => { setManager(v); setCrew(c => ({ ...c, workers: c.workers.filter(n => n !== v) })) }, value: manager, workers }),
        h(CrewEditor, { crew, onChange: setCrew, workers: workers.filter(w => w.name !== manager) }),
        h(SkillsField, { library: library.data, loading: library.isLoading, onChange: setSkills, value: chosenSkills })
      ),
      h(
        DialogFooter,
        null,
        h(Button, { onClick: onClose, variant: 'ghost' }, tr('Cancel')),
        h(
          Button,
          { disabled: !canCreate, onClick: () => create.mutate() },
          create.isPending ? h(GlyphSpinner, { ariaLabel: tr('creating') }) : h(Codicon, { name: MODE_META[mode].icon, size: '0.8rem' }),
          create.isPending ? (mode === 'coding' ? tr('Cloning & binding…') : tr('Creating…')) : tr('Create project')
        )
      )
    )
  )
}

function WorkspaceSettingsDialog({ open, onClose, overview }) {
  const qc = useQueryClient()
  const ws = overview.workspace
  const [skills, setSkills] = useState(ws?.skills || [])
  const [crew, setCrew] = useState(ws?.crew || crewDefaults(overview.workers))
  const library = useLibrary(open)

  useEffect(() => {
    if (open) {
      setSkills(ws?.skills || [])
      setCrew(ws?.crew || crewDefaults(overview.workers))
    }
  }, [open])

  const save = useMutation({
    mutationFn: () => api(`/workspaces/${encodeURIComponent(overview.board)}`, { method: 'PUT', body: { crew, mode: ws?.mode || 'work', skills } }),
    onSuccess: () => {
      host.notify({ kind: 'success', message: tr('Workspace updated.') })
      void qc.invalidateQueries({ queryKey: KEY })
      onClose()
    },
    onError: err => host.notify({ kind: 'error', message: errText(err) })
  })

  return h(
    Dialog,
    { open, onOpenChange: v => !v && onClose() },
    h(
      DialogContent,
      { style: { maxWidth: 640 } },
      h(
        DialogHeader,
        null,
        h(DialogTitle, null, tr('{0} · workspace', ws?.name || overview.board)),
        h(DialogDescription, null, ws?.repo_path ? tr('Coding workspace on {0}', tildify(ws.repo_path)) : tr('Swap the crew and the skills every card starts with.'))
      ),
      h(
        'div',
        { className: 'mc-form mc-form-scroll' },
        h(CrewEditor, { crew, onChange: setCrew, workers: overview.workers }),
        h(SkillsField, { library: library.data, loading: library.isLoading, onChange: setSkills, value: skills })
      ),
      h(DialogFooter, null, h(Button, { onClick: onClose, variant: 'ghost' }, tr('Cancel')), h(Button, { disabled: save.isPending, onClick: () => save.mutate() }, save.isPending ? tr('Saving…') : tr('Save')))
    )
  )
}

function WorkspaceBanner({ overview, onEdit }) {
  const ws = overview.workspace

  if (!ws) {
    return null
  }

  const meta = ws.mode ? MODE_META[ws.mode] : null

  return h(
    'div',
    { className: 'mc-ws-banner' },
    h(Codicon, { name: meta?.icon || 'project', size: '0.85rem' }),
    h('b', null, ws.name),
    h('span', null, meta ? tr('{0} workspace', tr(meta.label)) : tr('Board')),
    ws.repo_path ? h('code', { className: 'mc-key' }, tildify(ws.repo_path)) : null,
    ws.skills.length ? h('span', null, tr('· {0} skills preloaded', ws.skills.length)) : null,
    h(Button, { onClick: onEdit, size: 'xs', variant: 'ghost' }, meta ? tr('Edit') : tr('Set up'))
  )
}

// ── code page ────────────────────────────────────────────────────────────────

const LANG = {
  c: 'c', cc: 'cpp', cpp: 'cpp', cs: 'csharp', css: 'css', go: 'go', h: 'c', html: 'html', java: 'java', js: 'javascript', json: 'json',
  jsx: 'jsx', kt: 'kotlin', lua: 'lua', md: 'markdown', mjs: 'javascript', php: 'php', py: 'python', rb: 'ruby', rs: 'rust', sh: 'bash',
  sql: 'sql', swift: 'swift', toml: 'toml', ts: 'typescript', tsx: 'tsx', txt: 'text', yaml: 'yaml', yml: 'yaml', zsh: 'bash'
}

const langOf = path => LANG[(path.split('.').pop() || '').toLowerCase()] || 'text'

function buildTree(files) {
  const root = { dirs: {}, files: [] }

  for (const f of files) {
    const parts = f.split('/')
    let node = root

    for (const p of parts.slice(0, -1)) {
      node.dirs[p] ??= { dirs: {}, files: [] }
      node = node.dirs[p]
    }

    node.files.push({ name: parts[parts.length - 1], path: f })
  }

  return root
}

function TreeNode({ node, prefix, depth, open, toggle, selected, onSelect }) {
  return h(
    Fragment,
    null,
    Object.keys(node.dirs)
      .sort()
      .map(d => {
        const path = prefix ? `${prefix}/${d}` : d
        const isOpen = open.has(path)

        return h(
          Fragment,
          { key: path },
          h(
            'button',
            { type: 'button', className: 'mc-tree-row', style: { paddingLeft: 8 + depth * 12 }, onClick: () => toggle(path) },
            h(Codicon, { name: isOpen ? 'chevron-down' : 'chevron-right', size: '0.75rem' }),
            h(Codicon, { name: isOpen ? 'folder-opened' : 'folder', size: '0.8rem' }),
            d
          ),
          isOpen ? h(TreeNode, { depth: depth + 1, node: node.dirs[d], onSelect, open, prefix: path, selected, toggle }) : null
        )
      }),
    [...node.files]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(f =>
        h(
          'button',
          { key: f.path, type: 'button', className: 'mc-tree-row', 'data-on': selected === f.path || undefined, style: { paddingLeft: 22 + depth * 12 }, onClick: () => onSelect(f.path) },
          h(Codicon, { name: 'file', size: '0.8rem' }),
          f.name
        )
      )
  )
}

function FileViewer({ slug, path, refName }) {
  const file = useQuery({
    enabled: Boolean(path),
    queryKey: [...KEY, 'file', slug, refName, path],
    queryFn: () => api(`/code/${encodeURIComponent(slug)}/file?path=${encodeURIComponent(path)}&ref=${encodeURIComponent(refName)}`)
  })

  if (!path) {
    return h(Empty, { icon: 'file-code', title: tr('Pick a file') }, tr('Browse the repo at the base branch or any worker branch.'))
  }

  if (file.isLoading) {
    return h('div', { className: 'mc-pad' }, h(Skeleton, { style: { height: 260 } }))
  }

  if (file.error) {
    return h(ErrorState, { title: tr('Could not open file'), description: errText(file.error) })
  }

  const d = file.data
  const lines = d.content ? d.content.split('\n').length : 0

  return h(
    'div',
    { className: 'mc-file' },
    h(
      'div',
      { className: 'mc-file-head' },
      h(Codicon, { name: 'file-code', size: '0.8rem' }),
      h('span', { className: 'mc-mono' }, d.path),
      h('span', { className: 'mc-faint' }, tr('{0} lines · {1} B · {2}', lines, d.size, d.ref)),
      h('span', { className: 'mc-grow' }),
      d.content ? h(CopyButton, { buttonSize: 'xs', buttonVariant: 'ghost', label: tr('Copy'), text: d.content }) : null
    ),
    d.binary
      ? h('div', { className: 'mc-pop-hint' }, tr('Binary file — not shown.'))
      : d.too_large
        ? h('div', { className: 'mc-pop-hint' }, tr('File is too large to preview.'))
        : lines > 1500
          ? h('pre', { className: 'mc-pre mc-code-plain' }, d.content)
          : h('div', { className: 'mc-code' }, h(MessageTextContent, { media: false, text: '````' + langOf(d.path) + '\n' + d.content.replace(/\n$/, '') + '\n````' }))
  )
}

function parsePatch(patch) {
  const files = []
  let cur = null
  let oldNo = 0
  let newNo = 0

  for (const line of patch.split('\n')) {
    if (line.startsWith('diff --git ')) {
      const m = line.match(/^diff --git a\/(.+) b\/(.+)$/)
      cur = { path: m ? m[2] : line.slice(11), rows: [] }
      files.push(cur)
    } else if (!cur) {
      continue
    } else if (line.startsWith('@@')) {
      const m = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/)
      oldNo = m ? Number(m[1]) : 0
      newNo = m ? Number(m[2]) : 0
      cur.rows.push({ kind: 'hunk', text: line })
    } else if (/^(index |--- |\+\+\+ |new file|deleted file|similarity|rename |old mode|new mode|Binary)/.test(line)) {
      if (/^(new file|deleted file|rename |Binary)/.test(line)) {
        cur.note = line
      }
    } else if (line.startsWith('+')) {
      cur.rows.push({ kind: 'add', n: newNo++, text: line.slice(1) })
    } else if (line.startsWith('-')) {
      cur.rows.push({ kind: 'del', o: oldNo++, text: line.slice(1) })
    } else if (line.startsWith(' ')) {
      cur.rows.push({ kind: 'ctx', n: newNo++, o: oldNo++, text: line.slice(1) })
    }
  }

  return files
}

function DiffFile({ file, stat }) {
  const [open, setOpen] = useState(true)

  return h(
    'div',
    { className: 'mc-card mc-diff-file' },
    h(
      'button',
      { type: 'button', className: 'mc-diff-head', onClick: () => setOpen(!open) },
      h(Codicon, { name: open ? 'chevron-down' : 'chevron-right', size: '0.75rem' }),
      h('span', { className: 'mc-mono' }, file.path),
      file.note ? h('span', { className: 'mc-faint' }, file.note) : null,
      h('span', { className: 'mc-grow' }),
      stat ? h('span', { className: 'mc-diffstat' }, h('span', { 'data-k': 'add' }, `+${stat.added ?? '·'}`), h('span', { 'data-k': 'del' }, `−${stat.removed ?? '·'}`)) : null
    ),
    open
      ? h(
          'div',
          { className: 'mc-diff-body' },
          file.rows.map((r, i) =>
            h(
              'div',
              { key: i, className: 'mc-diff-row', 'data-k': r.kind },
              h('span', { className: 'mc-ln' }, r.kind === 'hunk' ? '' : (r.o ?? '')),
              h('span', { className: 'mc-ln' }, r.kind === 'hunk' ? '' : (r.n ?? '')),
              h('span', { className: 'mc-diff-sign' }, r.kind === 'add' ? '+' : r.kind === 'del' ? '−' : ''),
              h('span', { className: 'mc-diff-text' }, r.text || ' ')
            )
          )
        )
      : null
  )
}

function OpenPrButton({ slug, branch, prs }) {
  const qc = useQueryClient()
  const [confirm, setConfirm] = useState(false)
  const existing = branch.pr

  const create = useMutation({
    mutationFn: () => api(`/code/${encodeURIComponent(slug)}/pr`, { method: 'POST', timeoutMs: 260_000, body: { branch: branch.name } }),
    onSuccess: data => {
      host.notify({ kind: 'success', message: data.url ? tr('PR opened: {0}', data.url) : tr('PR opened.') })
      void qc.invalidateQueries({ queryKey: [...KEY, 'branches', slug] })
    },
    onError: err => host.notify({ kind: 'error', message: errText(err) })
  })

  if (existing) {
    return h(
      Button,
      { onClick: () => window.open(existing.url, '_blank', 'noopener'), size: 'xs', variant: 'outline' },
      h(Codicon, { name: 'git-pull-request', size: '0.8rem' }),
      `PR #${existing.number} · ${tr(String(existing.state).toLowerCase())}`
    )
  }

  const reason = !prs?.available ? trReason(prs?.reason) || tr('Pull requests are unavailable here.') : branch.ahead === 0 ? tr('No commits ahead of the base branch yet.') : null

  return h(
    'div',
    { className: 'mc-pr' },
    reason ? h('span', { className: 'mc-faint mc-pr-reason' }, reason) : null,
    h(
      Button,
      { 'aria-label': tr('Open PR'), disabled: Boolean(reason) || create.isPending, onClick: () => setConfirm(true), size: 'xs', title: reason || undefined },
      h(Codicon, { name: 'git-pull-request-create', size: '0.8rem' }),
      create.isPending ? tr('Opening…') : tr('Open PR')
    ),
    h(ConfirmDialog, {
      confirmLabel: tr('Push & open PR'),
      description: tr('This pushes {0} to origin and runs gh pr create --head {0} --fill.', branch.name),
      onClose: () => setConfirm(false),
      onConfirm: () => create.mutateAsync(),
      open: confirm,
      title: tr('Open a pull request?')
    })
  )
}

function BranchRow({ b, selected, onSelect }) {
  const t = b.task

  return h(
    'button',
    { type: 'button', className: 'mc-branch', 'data-on': selected || undefined, onClick: () => onSelect(b.name) },
    h(
      'div',
      { className: 'mc-branch-top' },
      t ? h(Avatar, { name: t.assignee, size: 20 }) : h(Codicon, { name: 'git-branch', size: '0.85rem' }),
      h('span', { className: 'mc-branch-name mc-mono' }, b.name),
      t ? h(Pill, { status: t.status }) : null
    ),
    h('div', { className: 'mc-branch-task' }, t ? `${t.assignee} · ${t.title}` : b.subject),
    h(
      'div',
      { className: 'mc-branch-meta' },
      h('span', { className: 'mc-ab', 'data-k': 'ahead' }, `↑${b.ahead}`),
      h('span', { className: 'mc-ab', 'data-k': 'behind' }, `↓${b.behind}`),
      b.dirty ? h('span', { className: 'mc-ab', 'data-k': 'dirty' }, tr('{0} uncommitted', b.dirty)) : null,
      b.pr ? h('span', { className: 'mc-ab', 'data-k': 'pr' }, `PR #${b.pr.number}`) : null,
      h('span', { className: 'mc-grow' }),
      h('span', { className: 'mc-faint' }, ago(b.committed_at))
    )
  )
}

function CodeView({ overview }) {
  const slug = overview.board
  const ws = overview.workspace
  const selected = useValue($codeBranch)
  const [tab, setTab] = useState('changes')
  const [refName, setRefName] = useState('')
  const [filePath, setFilePath] = useState(null)
  const [open, setOpen] = useState(() => new Set())

  const branches = useQuery({
    enabled: Boolean(ws?.repo_path),
    queryKey: [...KEY, 'branches', slug],
    queryFn: () => api(`/code/${encodeURIComponent(slug)}/branches`, { timeoutMs: 60_000 }),
    refetchInterval: 8_000
  })

  const list = branches.data?.branches || []
  const current = list.find(b => b.name === selected) || list[0]
  const base = branches.data?.base
  const viewRef = refName || base || ''

  const diff = useQuery({
    enabled: tab === 'changes' && Boolean(current),
    queryKey: [...KEY, 'diff', slug, current?.name, current?.sha, current?.dirty],
    queryFn: () => api(`/code/${encodeURIComponent(slug)}/diff?branch=${encodeURIComponent(current.name)}`)
  })

  const tree = useQuery({
    enabled: tab === 'files' && Boolean(viewRef),
    queryKey: [...KEY, 'tree', slug, viewRef],
    queryFn: () => api(`/code/${encodeURIComponent(slug)}/tree?ref=${encodeURIComponent(viewRef)}`)
  })

  const root = useMemo(() => buildTree(tree.data?.files || []), [tree.data])
  const patchFiles = useMemo(() => parsePatch(diff.data?.patch || ''), [diff.data?.patch])
  const dirtyFiles = useMemo(() => parsePatch(diff.data?.uncommitted || ''), [diff.data?.uncommitted])

  const toggle = p =>
    setOpen(s => {
      const n = new Set(s)

      if (!n.delete(p)) {
        n.add(p)
      }

      return n
    })

  if (!ws?.repo_path) {
    return h(Empty, { icon: 'code', title: tr('Not a coding workspace') }, tr('Create a coding workspace from a repo to browse code and worker branches.'))
  }

  const stats = Object.fromEntries((diff.data?.files || []).map(f => [f.path, f]))

  return h(
    'div',
    { className: 'mc-codepage' },
    h(
      'div',
      { className: 'mc-code-top' },
      h('h1', { className: 'mc-h1' }, ws.name),
      h('code', { className: 'mc-key' }, tildify(ws.repo_path)),
      base ? h('span', { className: 'mc-tag' }, h(Codicon, { name: 'git-branch', size: '0.75rem' }), base) : null,
      h(
        'span',
        { className: 'mc-tag' },
        h(Codicon, { name: branches.data?.prs?.available ? 'github' : 'cloud', size: '0.75rem' }),
        branches.data?.remote ? branches.data.remote.replace(/^https:\/\/github\.com\//, '') : tr('no remote')
      ),
      h('span', { className: 'mc-grow' }),
      h(SegmentedControl, { onChange: setTab, options: [{ id: 'changes', label: tr('Changes') }, { id: 'files', label: tr('Files') }], sizing: 'content', value: tab })
    ),
    h(
      'div',
      { className: 'mc-code-grid' },
      h(
        'aside',
        { className: 'mc-card mc-branches' },
        h('div', { className: 'mc-thread-head' }, h(Codicon, { name: 'git-branch', size: '0.85rem' }), tr('Worker branches'), h('span', { className: 'mc-count' }, list.length)),
        branches.isLoading
          ? h('div', { className: 'mc-pad' }, h(Skeleton, { style: { height: 64 } }))
          : branches.error
            ? h('div', { className: 'mc-pad' }, h(ErrorState, { title: tr('Could not read branches'), description: errText(branches.error) }))
            : list.length
              ? h(
                  'div',
                  { className: 'mc-branch-list' },
                  list.map(b =>
                    h(BranchRow, {
                      b,
                      key: b.name,
                      onSelect: n => {
                        $codeBranch.set(n)
                        setTab('changes')
                      },
                      selected: current?.name === b.name
                    })
                  )
                )
              : h(Empty, { icon: 'git-branch', title: tr('No worker branches yet') }, tr('Launch a team here — each card gets its own branch.'))
      ),
      tab === 'changes'
        ? h(
            'section',
            { className: 'mc-code-main' },
            current
              ? h(
                  Fragment,
                  null,
                  h(
                    'div',
                    { className: 'mc-card mc-branch-head' },
                    h('div', { className: 'mc-row' }, h('span', { className: 'mc-mono mc-branch-title' }, current.name), h('span', { className: 'mc-grow' }), h(OpenPrButton, { branch: current, prs: branches.data?.prs, slug })),
                    h('div', { className: 'mc-faint' }, `${tr(current.ahead === 1 ? '{0} commit ahead of {1}, {2} behind' : '{0} commits ahead of {1}, {2} behind', current.ahead, base, current.behind)}${current.worktree ? tr(' · worktree {0}', tildify(current.worktree)) : ''}`),
                    diff.data?.commits?.length
                      ? h(
                          'div',
                          { className: 'mc-commits' },
                          diff.data.commits.map(c =>
                            h('div', { key: c.sha, className: 'mc-commit' }, h('code', { className: 'mc-key' }, c.sha), h('span', { className: 'mc-ellipsis' }, c.subject), h('span', { className: 'mc-grow' }), h('span', { className: 'mc-faint' }, `${c.author} · ${ago(c.at)}`))
                          )
                        )
                      : null
                  ),
                  diff.isLoading
                    ? h(Skeleton, { style: { height: 200 } })
                    : diff.error
                      ? h(ErrorState, { title: tr('Could not load diff'), description: errText(diff.error) })
                      : h(
                          Fragment,
                          null,
                          h('div', { className: 'mc-section-head' }, h('h2', null, tr('Diff vs {0}', base)), h('span', { className: 'mc-count' }, patchFiles.length), h('span', { className: 'mc-faint mc-mono' }, `git diff ${base}...${current.name}`)),
                          patchFiles.length ? patchFiles.map(f => h(DiffFile, { file: f, key: f.path, stat: stats[f.path] })) : h(Empty, { icon: 'diff', title: tr('No committed changes yet') }),
                          dirtyFiles.length
                            ? h(Fragment, null, h('div', { className: 'mc-section-head' }, h('h2', null, tr('Uncommitted in worktree')), h('span', { className: 'mc-count' }, dirtyFiles.length)), dirtyFiles.map(f => h(DiffFile, { file: f, key: `u:${f.path}` })))
                            : null
                        )
                )
              : h(Empty, { icon: 'diff', title: tr('Select a branch') })
          )
        : h(
            'section',
            { className: 'mc-code-main mc-files' },
            h(
              'div',
              { className: 'mc-card mc-tree' },
              h(
                'div',
                { className: 'mc-tree-head' },
                h(
                  Select,
                  {
                    value: viewRef,
                    onValueChange: v => {
                      setRefName(v)
                      setFilePath(null)
                    }
                  },
                  h(SelectTrigger, { className: 'mc-select mc-select-sm', 'aria-label': tr('Branch') }, h(Codicon, { name: 'git-branch', size: '0.75rem' }), h(SelectValue, null)),
                  h(SelectContent, null, [base, ...list.map(b => b.name)].filter(Boolean).map(n => h(SelectItem, { key: n, value: n }, n)))
                )
              ),
              tree.isLoading
                ? h('div', { className: 'mc-pad' }, h(Skeleton, { style: { height: 120 } }))
                : h('div', { className: 'mc-tree-list' }, h(TreeNode, { depth: 0, node: root, onSelect: setFilePath, open, prefix: '', selected: filePath, toggle }))
            ),
            h('div', { className: 'mc-card mc-file-wrap' }, h(FileViewer, { path: filePath, refName: viewRef, slug }))
          )
    )
  )
}

// ── skills panel ─────────────────────────────────────────────────────────────

const DRAG_TYPE = 'text/x-mission-control-skill'

function SkillsPanel({ overview }) {
  const qc = useQueryClient()
  const library = useLibrary()
  const [search, setSearch] = useState('')
  const [source, setSource] = useState('all')
  const [picked, setPicked] = useState(null)
  const [hover, setHover] = useState(null)
  const workers = overview.workers
  const skills = library.data?.skills || []
  const term = search.trim().toLowerCase()
  const shown = skills.filter(s => (source === 'all' || s.source === source) && (!term || `${s.name} ${s.description} ${s.category}`.toLowerCase().includes(term)))
  const counts = Object.fromEntries((library.data?.sources || []).map(src => [src, skills.filter(s => s.source === src).length]))

  const save = useMutation({
    mutationFn: ({ name, list }) => api(`/workers/${encodeURIComponent(name)}/preload`, { method: 'PUT', body: { auto_load: list } }),
    onMutate: async ({ name, list }) => {
      const key = [...KEY, 'overview', $board.get()]
      await qc.cancelQueries({ queryKey: key })
      const prev = qc.getQueryData(key)

      if (prev) {
        qc.setQueryData(key, { ...prev, workers: prev.workers.map(w => (w.name === name ? { ...w, auto_load: list } : w)) })
      }

      return { key, prev }
    },
    onError: (err, _v, ctx) => {
      if (ctx?.prev) {
        qc.setQueryData(ctx.key, ctx.prev)
      }

      host.notify({ kind: 'error', message: errText(err) })
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: [...KEY, 'overview'] })
  })

  const setList = (w, list) => save.mutate({ list: [...new Set(list)], name: w.name })
  const add = (w, names) => setList(w, [...w.auto_load, ...names])
  const remove = (w, name) => setList(w, w.auto_load.filter(s => s !== name))

  return h(
    'div',
    { className: 'mc-skills-page' },
    h(
      'section',
      { className: 'mc-workers-intro' },
      h('h1', { className: 'mc-h1' }, tr('Skills')),
      h(
        'p',
        { className: 'mc-sub mc-left' },
        tr('{0} skills from {1} libraries. Every worker can reach all of them on demand — drag one onto a worker to preload it into every turn.', skills.length, (library.data?.sources || []).length)
      )
    ),
    h(
      'div',
      { className: 'mc-skills-grid' },
      h(
        'section',
        { className: 'mc-card mc-library' },
        h(
          'div',
          { className: 'mc-library-head' },
          h(SearchField, { placeholder: tr('Search skills…'), value: search, onChange: setSearch, variant: 'box' }),
          h(
            'div',
            { className: 'mc-packs' },
            ['all', ...(library.data?.sources || [])].map(src =>
              h(
                'button',
                { key: src, type: 'button', className: 'mc-chip mc-chip-ghost mc-chip-xs', 'data-on': source === src, onClick: () => setSource(src) },
                src === 'all' ? tr('All · {0}', skills.length) : `${src} · ${counts[src] ?? 0}`
              )
            )
          )
        ),
        h(
          'div',
          { className: 'mc-library-list' },
          library.isLoading
            ? h('div', { className: 'mc-pad' }, h(Skeleton, { style: { height: 200 } }))
            : library.error
              ? h(ErrorState, { title: tr('Could not list skills'), description: errText(library.error) })
              : shown.length === 0
                ? h(Empty, { icon: 'search', title: tr('No skills match') })
                : shown.map(s =>
                    h(
                      'div',
                      {
                        key: s.name,
                        className: 'mc-lib-row',
                        'data-on': picked === s.name || undefined,
                        'data-skill': s.name,
                        draggable: true,
                        onClick: () => setPicked(picked === s.name ? null : s.name),
                        onDragStart: e => {
                          e.dataTransfer.setData(DRAG_TYPE, s.name)
                          e.dataTransfer.setData('text/plain', s.name)
                          e.dataTransfer.effectAllowed = 'copy'
                        }
                      },
                      h(Codicon, { className: 'mc-grip', name: 'gripper', size: '0.8rem' }),
                      h('div', { className: 'mc-skill-text mc-grow' }, h('span', { className: 'mc-skill-name' }, s.name, h('span', { className: 'mc-skill-cat' }, s.category)), h('span', { className: 'mc-skill-desc' }, s.description)),
                      h('span', { className: 'mc-src', 'data-src': s.source }, s.source)
                    )
                  )
        )
      ),
      h(
        'aside',
        { className: 'mc-dropcol' },
        h('div', { className: 'mc-faint mc-drop-hint' }, picked ? tr('Toggle {0} per worker, or drag any skill onto a card.', picked) : tr('Drag a skill onto a worker to preload it — or click a skill to toggle it per worker.')),
        workers.map(w =>
          h(
            'div',
            {
              key: w.name,
              className: 'mc-card mc-drop',
              'data-hover': hover === w.name || undefined,
              'data-worker': w.name,
              onDragLeave: () => setHover(cur => (cur === w.name ? null : cur)),
              onDragOver: e => {
                e.preventDefault()
                e.dataTransfer.dropEffect = 'copy'
                setHover(w.name)
              },
              onDrop: e => {
                e.preventDefault()
                setHover(null)
                const name = e.dataTransfer.getData(DRAG_TYPE) || e.dataTransfer.getData('text/plain')

                if (name && !w.auto_load.includes(name)) {
                  add(w, [name])
                  host.notify({ kind: 'success', message: tr('{0} preloaded on {1}.', name, w.name) })
                }
              }
            },
            h(
              'div',
              { className: 'mc-drop-head' },
              h(Avatar, { name: w.name, size: 28 }),
              h('div', { className: 'mc-grow mc-minw0' }, h('div', { className: 'mc-worker-name' }, workerLabel(w)), h('div', { className: 'mc-faint mc-ellipsis' }, w.description)),
              picked ? h(Switch, { 'aria-label': tr('Preload {0} on {1}', picked, w.name), checked: w.auto_load.includes(picked), onCheckedChange: on => (on ? add(w, [picked]) : remove(w, picked)) }) : null
            ),
            h(
              'div',
              { className: 'mc-preloaded' },
              w.auto_load.length
                ? w.auto_load.map(s =>
                    h('span', { key: s, className: 'mc-skill-chip' }, s, h('button', { type: 'button', 'aria-label': tr('Remove {0} from {1}', s, w.name), onClick: () => remove(w, s) }, h(Codicon, { name: 'close', size: '0.65rem' })))
                  )
                : h('span', { className: 'mc-faint mc-small' }, tr('Nothing preloaded — drop skills here'))
            ),
            h(
              'div',
              { className: 'mc-packs' },
              Object.entries(library.data?.packs || {}).map(([id, names]) => {
                const on = names.length > 0 && names.every(n => w.auto_load.includes(n))

                return h(
                  'button',
                  {
                    key: id,
                    type: 'button',
                    className: 'mc-chip mc-chip-ghost mc-chip-xs',
                    'data-on': on,
                    onClick: () => (on ? setList(w, w.auto_load.filter(n => !names.includes(n))) : add(w, names))
                  },
                  h(Codicon, { name: on ? 'check' : 'add', size: '0.7rem' }),
                  tr('{0} pack', tr(MODE_META[id]?.label || id))
                )
              })
            )
          )
        )
      )
    )
  )
}

// ── group chats ──────────────────────────────────────────────────────────────

const $chatId = atom(null)

const isManager = w => /(^|[-_])(manager|lead)([-_]|$)/i.test(w.name) || /^(template\s+)?(general\s+)?manager\b/i.test(w.description || '')

function useChats() {
  return useQuery({
    queryKey: [...KEY, 'chats'],
    queryFn: () => api('/chats'),
    refetchInterval: query => (query.state.data?.chats?.some(c => c.busy) ? 3_000 : 15_000)
  })
}

function openChat(id) {
  $teamId.set(null)
  $chatId.set(id)
}

function NewChatDialog({ open, onClose, overview }) {
  const qc = useQueryClient()
  const workers = overview.workers
  const managers = workers.filter(isManager)
  const wsCrew = overview.workspace?.crew
  const managerTemplate = (overview.templates || []).find(t => isManager(t))
  const [name, setName] = useState('')
  const [manager, setManager] = useState('')
  const [crew, setCrew] = useState([])
  const [reviewer, setReviewer] = useState('none')

  useEffect(() => {
    if (!open) {
      return
    }

    const m = managers[0]?.name || ''
    const defaults = (wsCrew?.workers?.length ? wsCrew.workers : defaultRoles(workers).crew).filter(n => n !== m && workers.some(w => w.name === n))

    setName('')
    setManager(m)
    setCrew(defaults)
    setReviewer(wsCrew?.verifier && wsCrew.verifier !== m ? wsCrew.verifier : 'none')
  }, [open, managers.length])

  const onboardManager = useMutation({
    mutationFn: () =>
      api('/workers', {
        method: 'POST',
        timeoutMs: 60_000,
        body: {
          auto_load: managerTemplate?.auto_load || [],
          description: (managerTemplate?.description || 'Manager. Breaks goals into sub-goals, delegates to the crew and writes the final answer.').replace(/^Template\s+/i, ''),
          instructions: 'You run group chats in Mission Control: delegate to the crew through Kanban cards and report back clearly.',
          name: 'manager',
          template: managerTemplate?.name || null
        }
      }),
    onSuccess: data => {
      host.notify({ kind: 'success', message: tr('{0} onboarded from {1}.', data.worker.name, data.template) })
      setManager(data.worker.name)
      void qc.invalidateQueries({ queryKey: KEY })
    },
    onError: err => host.notify({ kind: 'error', message: errText(err) })
  })

  const create = useMutation({
    mutationFn: () =>
      api('/chats', {
        method: 'POST',
        body: { board: overview.board, crew, manager, name: name.trim(), reviewer: reviewer === 'none' ? null : reviewer }
      }),
    onSuccess: data => {
      void qc.invalidateQueries({ queryKey: [...KEY, 'chats'] })
      onClose()
      openChat(data.chat.id)
    },
    onError: err => host.notify({ kind: 'error', message: errText(err) })
  })

  const pool = workers.filter(w => w.name !== manager)

  return h(
    Dialog,
    { open, onOpenChange: v => !v && onClose() },
    h(
      DialogContent,
      { style: { maxWidth: 600 } },
      h(
        DialogHeader,
        null,
        h(DialogTitle, null, tr('New group chat')),
        h(DialogDescription, null, tr('You talk to the manager; it hands work to the crew as cards on {0} and reports back.', overview.workspace?.name || overview.board))
      ),
      h(
        'div',
        { className: 'mc-form mc-form-scroll' },
        h(
          'div',
          { className: 'mc-field' },
          h('span', { className: 'mc-field-label' }, tr('Manager')),
          managers.length
            ? h(
                Select,
                { value: manager, onValueChange: setManager },
                h(SelectTrigger, { className: 'mc-select', 'aria-label': tr('Manager') }, h(SelectValue, null)),
                h(SelectContent, null, workers.map(w => h(SelectItem, { key: w.name, value: w.name }, `${workerLabel(w)}${isManager(w) ? tr(' · manager') : ''}`)))
              )
            : h(
                'div',
                { className: 'mc-onboard-manager' },
                h('span', { className: 'mc-faint' }, managerTemplate ? tr('No manager on the roster yet. Onboard one from {0}:', managerTemplate.name) : tr('No manager on the roster yet.')),
                h(
                  Button,
                  { disabled: onboardManager.isPending, onClick: () => onboardManager.mutate(), size: 'sm' },
                  onboardManager.isPending ? h(GlyphSpinner, { ariaLabel: tr('onboarding') }) : h(Codicon, { name: 'person-add', size: '0.8rem' }),
                  onboardManager.isPending ? tr('Onboarding…') : tr('Onboard "manager"')
                )
              )
        ),
        h(
          'div',
          { className: 'mc-field' },
          h('span', { className: 'mc-field-label' }, tr('Crew · {0}', crew.length)),
          h(
            'div',
            { className: 'mc-packs' },
            pool
              .filter(w => w.name !== reviewer)
              .map(w =>
                h(CrewChip, {
                  key: w.name,
                  on: crew.includes(w.name),
                  onToggle: () => setCrew(c => (c.includes(w.name) ? c.filter(n => n !== w.name) : [...c, w.name])),
                  worker: w
                })
              )
          )
        ),
        h(
          'label',
          { className: 'mc-field' },
          h('span', { className: 'mc-field-label' }, tr('Reviewer (optional)')),
          h(
            Select,
            { value: reviewer, onValueChange: v => { setReviewer(v); setCrew(c => c.filter(n => n !== v)) } },
            h(SelectTrigger, { className: 'mc-select', 'aria-label': tr('Reviewer') }, h(SelectValue, null)),
            h(SelectContent, null, h(SelectItem, { value: 'none' }, tr('No reviewer')), pool.map(w => h(SelectItem, { key: w.name, value: w.name }, workerLabel(w))))
          )
        ),
        h(
          'label',
          { className: 'mc-field' },
          h('span', { className: 'mc-field-label' }, tr('Name (optional)')),
          h(Input, { 'aria-label': tr('Chat name'), onChange: e => setName(e.target.value), placeholder: manager ? `${manager} + ${crew.length}` : tr('Weekly admin'), value: name })
        )
      ),
      h(
        DialogFooter,
        null,
        h(Button, { onClick: onClose, variant: 'ghost' }, tr('Cancel')),
        h(
          Button,
          { disabled: !manager || crew.length === 0 || create.isPending, onClick: () => create.mutate() },
          h(Codicon, { name: 'comment-discussion', size: '0.8rem' }),
          create.isPending ? tr('Opening…') : tr('Start chat')
        )
      )
    )
  )
}

function ChatsSection({ onNew }) {
  const { data, isLoading } = useChats()
  const chats = data?.chats || []

  return h(
    'section',
    { className: 'mc-chats' },
    h(SectionHead, { count: chats.length, title: tr('Group chats') }, h(Button, { onClick: onNew, size: 'xs', variant: 'ghost' }, h(Codicon, { name: 'add', size: '0.75rem' }), tr('New group chat'))),
    isLoading
      ? h(Skeleton, { style: { height: 64 } })
      : chats.length
        ? h(
            'div',
            { className: 'mc-chat-grid' },
            chats.map(c =>
              h(
                'button',
                { key: c.id, type: 'button', className: 'mc-card mc-chat-card', 'data-busy': c.busy || undefined, onClick: () => openChat(c.id) },
                h(
                  'div',
                  { className: 'mc-chat-card-top' },
                  h(Avatar, { name: c.manager, size: 26, ring: c.busy ? 'live' : undefined }),
                  h('span', { className: 'mc-stack' }, c.crew.slice(0, 4).map(n => h(Avatar, { key: n, name: n, size: 18 }))),
                  h('span', { className: 'mc-grow' }),
                  h('span', { className: 'mc-faint' }, c.busy ? tr('working…') : ago(c.updated_at))
                ),
                h('div', { className: 'mc-chat-card-name' }, c.name),
                h('div', { className: 'mc-chat-card-last' }, c.last ? `${c.last.kind === 'user' ? tr('You') : c.manager}: ${plain(c.last.text)}` : tr('{0} manages {1}', c.manager, c.crew.join(', ')))
              )
            )
          )
        : h(
            'button',
            { type: 'button', className: 'mc-card mc-chat-empty', onClick: onNew },
            h(Codicon, { name: 'comment-discussion', size: '1rem' }),
            h('span', null, h('b', null, tr('Start a group chat')), tr(' — talk to a manager, it runs the crew for you.'))
          )
  )
}

function ToolRow({ entry, result }) {
  let input = entry.input

  try {
    const parsed = typeof input === 'string' ? JSON.parse(input.replace(/'/g, '"')) : input

    input = parsed?.command || JSON.stringify(parsed)
  } catch {
    // keep raw
  }

  return h(
    'details',
    { className: 'mc-toolrow', 'data-error': result?.is_error || undefined },
    h('summary', null, h(Codicon, { name: result ? (result.is_error ? 'error' : 'terminal') : 'loading', size: '0.75rem', spinning: !result }), h('span', { className: 'mc-mono mc-ellipsis' }, `${entry.name}: ${input}`)),
    result?.output ? h('pre', { className: 'mc-pre' }, String(result.output).slice(0, 2000)) : null
  )
}

function ChatTranscript({ chat }) {
  const listRef = useRef(null)
  const results = Object.fromEntries(chat.entries.filter(e => e.kind === 'tool_result').map(e => [e.id, e]))
  const visible = chat.entries.filter(e => e.kind !== 'tool_result')
  const liveText = chat.live?.text || ''

  useEffect(() => {
    const el = listRef.current

    if (el) {
      el.scrollTop = el.scrollHeight
    }
  }, [visible.length, liveText.length])

  return h(
    'div',
    { className: 'mc-convo', ref: listRef },
    visible.length === 0 ? h(Empty, { icon: 'comment-discussion', title: tr('Say hi to {0}', chat.manager) }, tr('Ask for anything — it answers itself or splits the work across the crew.')) : null,
    visible.map((e, i) => {
      if (e.kind === 'tool') {
        return h(ToolRow, { entry: e, key: i, result: results[e.id] })
      }

      if (e.kind === 'event' || e.kind === 'error') {
        return h('div', { key: i, className: 'mc-convo-event', 'data-error': e.kind === 'error' || undefined }, h(Codicon, { name: e.kind === 'error' ? 'error' : 'info', size: '0.75rem' }), e.kind === 'event' ? trEvent(e.text) : e.text)
      }

      const me = e.kind === 'user'

      return h(
        'div',
        { key: i, className: 'mc-msg', 'data-me': me || undefined },
        me ? null : h(Avatar, { name: e.author || chat.manager, size: 26 }),
        h(
          'div',
          { className: 'mc-msg-col' },
          h('div', { className: 'mc-msg-meta' }, h('b', null, me ? tr('You') : e.author), h('span', { className: 'mc-faint' }, ago(e.ts))),
          e.attachments?.length
            ? h(
                'div',
                { className: 'mc-msg-files' },
                e.attachments.map(a =>
                  h(
                    'a',
                    { className: 'mc-msg-file', href: `/api/plugins/${ID}/uploads/${a.id}`, key: a.id, rel: 'noreferrer', target: '_blank', title: a.path },
                    a.type?.startsWith('image/') ? h('img', { alt: a.name, loading: 'lazy', src: `/api/plugins/${ID}/uploads/${a.id}` }) : h(Fragment, null, h(Codicon, { name: 'file', size: '0.85rem' }), h('span', { className: 'mc-ellipsis' }, a.name))
                  )
                )
              )
            : null,
          e.text ? h('div', { className: 'mc-bubble' }, h(Markdown, { text: e.text })) : null
        )
      )
    }),
    chat.live
      ? h(
          'div',
          { className: 'mc-msg' },
          h(Avatar, { name: chat.manager, size: 26, ring: 'live' }),
          h(
            'div',
            { className: 'mc-msg-col' },
            h('div', { className: 'mc-msg-meta' }, h('b', null, chat.manager), h(GlyphSpinner, { ariaLabel: tr('working') }), h('span', { className: 'mc-faint' }, chat.live.kind === 'report' ? tr('reading the crew’s handoffs…') : tr('working…'))),
            liveText ? h('div', { className: 'mc-bubble' }, h(Markdown, { text: liveText })) : null
          )
        )
      : null
  )
}

function fmtTokens(n) {
  if (!n) {
    return '0'
  }

  return n >= 10_000 ? `${(n / 1000).toFixed(0)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n)
}

function prettyArgs(raw) {
  try {
    const v = JSON.parse(raw || '{}')

    if (v && typeof v === 'object') {
      if (typeof v.command === 'string') {
        return v.command
      }

      return JSON.stringify(v, null, 2)
    }
  } catch {
    // not JSON
  }

  return raw || ''
}

function SessionStep({ step, results }) {
  if (step.role === 'user') {
    return h(
      'details',
      { className: 'mc-step mc-step-user' },
      h('summary', null, h(Codicon, { name: 'note', size: '0.75rem' }), h('span', { className: 'mc-ellipsis' }, (step.content || '').split('\n')[0] || tr('Brief'))),
      h('pre', { className: 'mc-pre' }, step.content)
    )
  }

  if (step.role !== 'assistant') {
    return null
  }

  return h(
    Fragment,
    null,
    step.reasoning
      ? h('details', { className: 'mc-step mc-step-think' }, h('summary', null, h(Codicon, { name: 'lightbulb', size: '0.75rem' }), tr('Thinking')), h('div', { className: 'mc-step-thinktext' }, step.reasoning))
      : null,
    step.content ? h('div', { className: 'mc-step mc-step-say' }, h(Markdown, { text: step.content })) : null,
    step.tool_calls.map(c => {
      const res = results[c.id]
      const args = prettyArgs(c.arguments)
      const failed = res && /"(error|is_error)"\s*:\s*(true|")/i.test(res.content || '')

      return h(
        'details',
        { className: 'mc-step mc-step-tool', key: c.id, 'data-error': failed || undefined },
        h(
          'summary',
          null,
          h(Codicon, { name: res ? (failed ? 'error' : 'terminal') : 'loading', size: '0.75rem', spinning: !res }),
          h('b', null, c.name),
          h('span', { className: 'mc-mono mc-ellipsis' }, args.replace(/\s+/g, ' ').slice(0, 160))
        ),
        h('div', { className: 'mc-step-label' }, tr('Input')),
        h('pre', { className: 'mc-pre' }, args),
        res ? h('div', { className: 'mc-step-label' }, tr('Output')) : null,
        res ? h('pre', { className: 'mc-pre' }, res.content || tr('(empty)')) : null
      )
    })
  )
}

// The worker's actual Hermes session for one card: every message, tool call (input + output),
// reasoning the model exposed, and token use — read from the worker profile's own state.db.
function SessionView({ board, task }) {
  const [pick, setPick] = useState(null)
  const live = task.status === 'running' || task.status === 'review'
  const listRef = useRef(null)
  const stickRef = useRef(true)

  const { data, error, isLoading } = useQuery({
    queryKey: [...KEY, 'session', board, task.id, pick],
    queryFn: () => api(`/tasks/${encodeURIComponent(task.id)}/session${q(board)}${pick ? `&session=${encodeURIComponent(pick)}` : ''}`),
    refetchInterval: live ? 2_500 : false
  })

  useEffect(() => {
    const el = listRef.current

    if (el && stickRef.current) {
      el.scrollTop = el.scrollHeight
    }
  }, [data?.steps?.length])

  const results = useMemo(() => Object.fromEntries((data?.steps || []).filter(st => st.role === 'tool').map(st => [st.tool_call_id, st])), [data])
  const sess = data?.session

  return h(
    'div',
    { className: 'mc-block mc-session' },
    h(
      'div',
      { className: 'mc-block-label mc-row' },
      h(Codicon, { name: 'pulse', size: '0.75rem' }),
      tr('Session · {0} · {1}', task.assignee, task.id),
      live ? h(GlyphSpinner, { ariaLabel: tr('live') }) : null,
      h('span', { className: 'mc-grow' }),
      data?.sessions?.length > 1
        ? h(
            'select',
            { className: 'mc-session-pick', onChange: e => setPick(e.target.value), value: sess?.id || '' },
            data.sessions.map((r, i) => h('option', { key: r.id, value: r.id }, tr('Run {0} · {1}', i + 1, ago(r.started_at))))
          )
        : null
    ),
    sess
      ? h(
          'div',
          { className: 'mc-session-stats' },
          h('span', null, h('b', null, fmtTokens(sess.input_tokens)), tr(' in')),
          h('span', null, h('b', null, fmtTokens(sess.output_tokens)), tr(' out')),
          h('span', null, h('b', null, fmtTokens(sess.reasoning_tokens)), tr(' thinking')),
          sess.cache_read_tokens ? h('span', null, h('b', null, fmtTokens(sess.cache_read_tokens)), tr(' cached')) : null,
          h('span', null, h('b', null, sess.tool_call_count || 0), tr(' tool calls')),
          h('span', null, h('b', null, sess.message_count || 0), tr(' messages')),
          sess.model ? h('span', { className: 'mc-faint' }, sess.model) : null,
          h('span', { className: 'mc-faint' }, sess.ended_at ? tr('took {0}', elapsed(sess.started_at, sess.ended_at)) : tr('started {0}', ago(sess.started_at)))
        )
      : null,
    isLoading
      ? h(Skeleton, { style: { height: 120 } })
      : error
        ? h('div', { className: 'mc-faint' }, errText(error))
        : !sess
          ? h('div', { className: 'mc-faint' }, live ? tr('Starting… the session appears once the worker picks the card up.') : tr('No session recorded for this card yet.'))
          : h(
              'div',
              {
                className: 'mc-session-steps',
                ref: listRef,
                onScroll: e => {
                  const el = e.currentTarget
                  stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
                }
              },
              data.steps.map(st => h(SessionStep, { key: st.id, results, step: st })),
              !data.steps.some(st => st.reasoning) && sess.reasoning_tokens
                ? h('div', { className: 'mc-faint mc-small' }, tr("The model spent {0} thinking tokens; this provider doesn't return the thinking text.", fmtTokens(sess.reasoning_tokens)))
                : null
            )
  )
}

function WorkerTab({ chat, name }) {
  const qc = useQueryClient()
  const cards = chat.tasks.filter(t => t.assignee === name).reverse()
  const current = cards[0]
  const [text, setText] = useDraft(`worker:${chat.id}:${name}`)
  const live = current && (current.status === 'running' || current.status === 'review')
  const w = useMemo(() => ({ name }), [name])
  const [openCard, setOpenCard] = useState(null)
  const sessionCard = cards.find(t => t.id === openCard) || current
  useTick(5_000, Boolean(live))

  const log = useQuery({
    enabled: Boolean(current),
    queryKey: [...KEY, 'log', chat.board, current?.id],
    queryFn: () => api(`/tasks/${encodeURIComponent(current.id)}/log${q(chat.board)}`),
    refetchInterval: live ? 3_000 : false
  })

  const send = useMutation({
    mutationFn: () => api(`/chats/${chat.id}/worker-message`, { method: 'POST', body: { body: text, task_id: current.id } }),
    onSuccess: () => {
      setText('')
      host.notify({ kind: 'success', message: tr('Comment posted on {0}.', current.id) })
      void qc.invalidateQueries({ queryKey: [...KEY, 'chat', chat.id] })
    },
    onError: err => host.notify({ kind: 'error', message: errText(err) })
  })

  return h(
    'div',
    { className: 'mc-wtab' },
    h('div', { className: 'mc-wtab-head' }, h(Avatar, { name: w.name, size: 30, ring: live ? 'live' : undefined }), h('div', { className: 'mc-grow mc-minw0' }, h('div', { className: 'mc-worker-name' }, name), h('div', { className: 'mc-faint' }, tr(cards.length === 1 ? '{0} card in this chat' : '{0} cards in this chat', cards.length)))),
    cards.length === 0
      ? h(Empty, { icon: 'person', title: tr('No cards yet') }, tr("{0} hasn't handed {1} anything in this chat.", chat.manager, name))
      : cards.map(t =>
          h(
            'div',
            { key: t.id, className: 'mc-card mc-wcard', 'data-tone': tone(t.status) },
            h(
              'div',
              { className: 'mc-row' },
              h('span', { className: 'mc-wcard-title' }, t.title),
              h('span', { className: 'mc-grow' }),
              h(Button, { 'data-on': sessionCard?.id === t.id || undefined, onClick: () => setOpenCard(t.id), size: 'xs', variant: sessionCard?.id === t.id ? 'secondary' : 'ghost' }, h(Codicon, { name: 'pulse', size: '0.75rem' }), tr('Session')),
              h(Pill, { status: t.status })
            ),
            h('div', { className: 'mc-faint' }, `${t.id}${t.status === 'running' ? tr(' · working {0}', elapsed(t.run_started_at || t.started_at)) : t.completed_at ? tr(' · done in {0}', elapsed(t.started_at, t.completed_at)) : ''}${t.branch_name ? ` · ${t.branch_name}` : ''}`),
            t.summary ? h(Markdown, { text: t.summary }) : t.last_failure_error ? h('div', { className: 'mc-error-text mc-small' }, t.last_failure_error) : null
          )
        ),
    sessionCard ? h(SessionView, { board: chat.board, key: sessionCard.id, task: sessionCard }) : null,
    current && log.data?.exists ? h('details', { className: 'mc-block mc-details' }, h('summary', { className: 'mc-block-label' }, tr('Raw worker log · {0}', current.id)), h('pre', { className: 'mc-pre mc-log' }, log.data.content.trim().split('\n').slice(-60).join('\n'))) : null,
    current
      ? h(
          'div',
          { className: 'mc-thread-input' },
          h(Textarea, {
            'aria-label': tr('Message {0}', name),
            onChange: e => setText(e.target.value),
            onKeyDown: e => {
              if (isSubmitEnter(e) && !e.shiftKey) {
                e.preventDefault()

                if (text.trim() && !send.isPending) {
                  send.mutate()
                }
              }
            },
            placeholder: tr('Message {0} (comment on {1})…', name, current.id),
            rows: 2,
            value: text
          }),
          h(Button, { 'aria-label': tr('Send to {0}', name), disabled: !text.trim() || send.isPending, onClick: () => send.mutate(), size: 'icon-xs' }, h(Codicon, { name: 'send', size: '0.8rem' }))
        )
      : null
  )
}

function ChatView({ id, onBack, project = false }) {
  const qc = useQueryClient()
  const [text, setText] = useDraft(`chat:${id}`)
  const [tab, setTab] = useState('thread')
  const [mobileTab, setMobileTab] = useState('manager')
  const [renaming, setRenaming] = useState(false)
  const [draftName, setDraftName] = useState('')
  const [files, setFiles] = useState([])
  const [dragging, setDragging] = useState(false)
  const fileInputRef = useRef(null)

  const addFiles = list => {
    for (const file of Array.from(list || [])) {
      const key = randomUuid()
      const preview = file.type.startsWith('image/') ? URL.createObjectURL(file) : null

      setFiles(fs => [...fs, { key, name: file.name || 'pasted-image.png', type: file.type, size: file.size, preview, status: 'uploading' }])
      const reader = new FileReader()

      reader.onload = () =>
        api(`/chats/${id}/uploads`, { method: 'POST', body: { name: file.name || 'pasted-image.png', type: file.type, data: String(reader.result) } })
          .then(r => setFiles(fs => fs.map(f => (f.key === key ? { ...f, id: r.upload.id, name: r.upload.name, status: 'ready' } : f))))
          .catch(err => {
            setFiles(fs => fs.map(f => (f.key === key ? { ...f, status: 'error' } : f)))
            host.notify({ kind: 'error', message: `${file.name}: ${errText(err)}` })
          })
      reader.readAsDataURL(file)
    }
  }

  const { data: chat, error, isLoading } = useQuery({
    queryKey: [...KEY, 'chat', id],
    queryFn: () => api(`/chats/${id}`),
    refetchInterval: query => {
      const d = query.state.data

      return d?.busy || d?.tasks?.some(t => !['done', 'blocked'].includes(t.status)) ? 1_500 : 8_000
    }
  })

  const send = useMutation({
    mutationFn: ({ body, attachments }) => api(`/chats/${id}/messages`, { method: 'POST', body: { body, attachments } }),
    onMutate: () => {
      setText('')
      setFiles([])
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: [...KEY, 'chat', id] })
      void qc.invalidateQueries({ queryKey: [...KEY, 'artifacts'] })
    },
    onError: err => host.notify({ kind: 'error', message: errText(err) })
  })

  const patch = useMutation({
    mutationFn: body => api(`/chats/${id}`, { method: 'PATCH', body }),
    onSuccess: (_d, body) => {
      void qc.invalidateQueries({ queryKey: [...KEY, 'chats'] })
      void qc.invalidateQueries({ queryKey: [...KEY, 'chat', id] })

      if (body.archived) {
        host.notify({ kind: 'success', message: tr('Chat archived.') })
        onBack()
      }
    },
    onError: err => host.notify({ kind: 'error', message: errText(err) })
  })

  const back = h(Button, { onClick: onBack, size: 'xs', variant: 'ghost' }, h(Codicon, { name: 'arrow-left', size: '0.8rem' }), project ? tr('Projects') : tr('Back'))

  if (error) {
    return h('div', null, back, h('div', { className: 'mc-center' }, h(ErrorState, { title: tr('Could not open this chat'), description: errText(error) })))
  }

  if (isLoading || !chat) {
    return h('div', null, back, h('div', { className: 'mc-center' }, h(Loader, { type: 'lemniscate-bloom' })))
  }

  const members = [...chat.crew, ...(chat.reviewer ? [chat.reviewer] : [])]
  const activeOf = n => chat.tasks.some(t => t.assignee === n && (t.status === 'running' || t.status === 'review'))
  const uploading = files.some(f => f.status === 'uploading')
  const ready = files.filter(f => f.status === 'ready')
  const submit = () => !uploading && (text.trim() || ready.length) && send.mutate({ body: text.trim(), attachments: ready.map(f => f.id) })

  const tabs = h(
    'div',
    { className: 'mc-chat-tabs' },
    h('button', { type: 'button', className: 'mc-chip mc-chip-ghost mc-chip-xs', 'data-on': tab === 'thread', onClick: () => setTab('thread') }, h(Codicon, { name: 'comment-discussion', size: '0.7rem' }), tr('Team thread · {0}', chat.thread.length)),
    members.map(n =>
      h(
        'button',
        { key: n, type: 'button', className: 'mc-chip mc-chip-xs', 'data-on': tab === n, onClick: () => setTab(n) },
        h(Avatar, { name: n, size: 16, ring: activeOf(n) ? 'live' : undefined }),
        n === chat.reviewer ? tr('{0} · reviewer', n) : n
      )
    )
  )

  const side = h(
    'aside',
    { className: 'mc-card mc-chat-side', 'data-mobile-hidden': mobileTab === 'manager' || undefined },
    tabs,
    h(
      'div',
      { className: 'mc-chat-side-body' },
      tab === 'thread'
        ? chat.thread.length
          ? chat.thread.map(e => h(ThreadEntry, { entry: e, human: chat.human, key: e.id, nodesById: Object.fromEntries(chat.tasks.map(t => [t.id, t])) }))
          : h(Empty, { icon: 'comment-discussion', title: tr('No crew chatter yet') }, tr('Comments on this chat’s cards show up here.'))
        : h(WorkerTab, { chat, key: tab, name: tab })
    )
  )

  return h(
    'div',
    { className: 'mc-chat' },
    h(
      'div',
      { className: 'mc-detail-top' },
      back,
      h('span', { className: 'mc-grow' }),
      project ? null : h(Button, { onClick: () => patch.mutate({ archived: !chat.archived }), size: 'xs', variant: 'ghost' }, h(Codicon, { name: 'archive', size: '0.8rem' }), chat.archived ? tr('Unarchive') : tr('Archive'))
    ),
    h(
      'header',
      { className: 'mc-chat-header' },
      h(Avatar, { name: chat.manager, size: 36, ring: chat.busy ? 'live' : undefined }),
      h(
        'div',
        { className: 'mc-grow mc-minw0' },
        renaming
          ? h(Input, {
              autoFocus: true,
              'aria-label': tr('Rename chat'),
              onBlur: () => {
                setRenaming(false)

                if (draftName.trim() && draftName.trim() !== chat.name) {
                  patch.mutate({ name: draftName.trim() })
                }
              },
              onChange: e => setDraftName(e.target.value),
              onKeyDown: e => e.key === 'Enter' && e.currentTarget.blur(),
              value: draftName
            })
          : h(
              'button',
              { type: 'button', className: 'mc-chat-title', title: tr('Rename'), onClick: () => { setDraftName(chat.name); setRenaming(true) } },
              chat.name,
              h(Codicon, { name: 'edit', size: '0.75rem' })
            ),
        h('div', { className: 'mc-faint mc-ellipsis' }, `${tr('{0} manages {1}', chat.manager, chat.crew.join(', '))}${chat.reviewer ? tr(' · reviewer {0}', chat.reviewer) : ''}${tr(' · board {0}', chat.board)}`)
      ),
      h('span', { className: 'mc-stack' }, members.map(n => h(Avatar, { key: n, name: n, size: 22, ring: activeOf(n) ? 'live' : undefined })))
    ),
    h(SegmentedControl, {
      className: 'mc-chat-mobile-tabs',
      onChange: setMobileTab,
      options: [
        { id: 'manager', label: chat.manager },
        { id: 'crew', label: tr('Crew · {0} cards', chat.tasks.length) }
      ],
      sizing: 'content',
      value: mobileTab
    }),
    h(
      'div',
      { className: 'mc-chat-grid' },
      h(
        'section',
        {
          className: 'mc-card mc-chat-main',
          'data-dragging': dragging || undefined,
          'data-mobile-hidden': mobileTab !== 'manager' || undefined,
          onDragLeave: e => {
            if (!e.currentTarget.contains(e.relatedTarget)) {
              setDragging(false)
            }
          },
          onDragOver: e => {
            if (e.dataTransfer?.types?.includes(tr('Files'))) {
              e.preventDefault()
              setDragging(true)
            }
          },
          onDrop: e => {
            if (e.dataTransfer?.files?.length) {
              e.preventDefault()
              setDragging(false)
              addFiles(e.dataTransfer.files)
            }
          }
        },
        dragging ? h('div', { className: 'mc-dropzone' }, h(Codicon, { name: 'cloud-upload', size: '1.4rem' }), tr('Drop to attach — saved to this project')) : null,
        h(ChatTranscript, { chat }),
        h(
          'div',
          { className: 'mc-thread-compose' },
          chat.queued ? h('span', { className: 'mc-faint mc-small' }, tr('{0} message(s) queued after this turn', chat.queued)) : null,
          files.length
            ? h(
                'div',
                { className: 'mc-attach-row' },
                files.map(f =>
                  h(
                    'span',
                    { className: 'mc-attach', 'data-status': f.status, key: f.key, title: f.name },
                    f.preview ? h('img', { alt: '', src: f.preview }) : h(Codicon, { name: 'file', size: '0.8rem' }),
                    h('span', { className: 'mc-ellipsis' }, f.name),
                    f.status === 'uploading' ? h(GlyphSpinner, { ariaLabel: tr('uploading') }) : null,
                    h('button', { 'aria-label': tr('Remove {0}', f.name), onClick: () => setFiles(fs => fs.filter(x => x.key !== f.key)), type: 'button' }, h(Codicon, { name: 'close', size: '0.7rem' }))
                  )
                )
              )
            : null,
          h(
            'div',
            { className: 'mc-thread-input' },
            h('input', { hidden: true, multiple: true, onChange: e => { addFiles(e.target.files); e.target.value = '' }, ref: fileInputRef, type: 'file' }),
            h(Button, { 'aria-label': tr('Attach files'), disabled: chat.archived, onClick: () => fileInputRef.current?.click(), size: 'icon-xs', variant: 'ghost' }, h(Codicon, { name: 'attach', size: '0.85rem' })),
            h(Textarea, {
              'aria-label': tr('Message {0}', chat.manager),
              disabled: chat.archived,
              onPaste: e => {
                const pasted = Array.from(e.clipboardData?.files || [])

                if (pasted.length) {
                  e.preventDefault()
                  addFiles(pasted)
                }
              },
              onChange: e => setText(e.target.value),
              onKeyDown: e => {
                if (isSubmitEnter(e) && !e.shiftKey) {
                  e.preventDefault()
                  submit()
                }
              },
              placeholder: chat.archived ? tr('Archived — unarchive to continue') : tr('Message {0}… (drop or paste files)', chat.manager),
              rows: 2,
              value: text
            }),
            h(Button, { 'aria-label': tr('Send to manager'), disabled: (!text.trim() && !ready.length) || uploading || chat.archived, onClick: submit, size: 'icon-xs' }, h(Codicon, { name: 'send', size: '0.8rem' }))
          )
        )
      ),
      side
    )
  )
}

// ── projects ─────────────────────────────────────────────────────────────────

const $project = atom(null)

function openProject(slug, view = 'chat') {
  switchWorkspace(slug)
  $project.set(slug)
  $view.set(view)
  storage?.set('project', slug)
}

function closeProject() {
  $project.set(null)
  $teamId.set(null)
  $chatId.set(null)
  $view.set('projects')
  storage?.remove('project')
}

function useProjects() {
  return useQuery({
    queryKey: [...KEY, 'projects'],
    queryFn: () => api('/projects'),
    refetchInterval: query => (query.state.data?.projects?.some(p => p.chat?.busy || p.cards_open) ? 4_000 : 20_000)
  })
}

function ProjectCard({ p }) {
  const meta = p.mode ? MODE_META[p.mode] : null
  const members = [p.manager, ...((p.crew?.workers || []).filter(n => n !== p.manager))].filter(Boolean)
  const where = p.folder || p.repo_path
  const last = p.chat?.last

  return h(
    'button',
    { type: 'button', className: 'mc-card mc-project', 'data-busy': p.chat?.busy || undefined, onClick: () => openProject(p.slug) },
    h(
      'div',
      { className: 'mc-project-top' },
      h('span', { className: 'mc-project-icon', 'data-mode': p.mode }, h(Codicon, { name: meta?.icon || 'project', size: '0.95rem' })),
      h('div', { className: 'mc-grow mc-minw0' }, h('div', { className: 'mc-project-name' }, p.name), where ? h('div', { className: 'mc-faint mc-ellipsis mc-mono' }, tildify(where)) : null),
      p.chat?.busy ? h(Pill, { status: 'running' }, tr('Working')) : h('span', { className: 'mc-faint' }, ago(p.updated_at))
    ),
    h('div', { className: 'mc-project-last' }, last ? `${last.kind === 'user' ? tr('You') : p.manager}: ${plain(last.text)}` : p.has_brief ? tr('Brief ready — say hi to the manager.') : tr('{0} is ready when you are.', p.manager || tr('Manager'))),
    h(
      'div',
      { className: 'mc-project-foot' },
      h('span', { className: 'mc-stack' }, members.slice(0, 5).map((n, i) => h(Avatar, { key: n, name: n, size: i === 0 ? 22 : 20, ring: i === 0 && p.chat?.busy ? 'live' : undefined }))),
      h('span', { className: 'mc-grow' }),
      p.cards_open ? h('span', { className: 'mc-tag', 'data-k': 'open' }, h(Codicon, { name: 'pulse', size: '0.7rem' }), tr('{0} in progress', p.cards_open)) : null,
      p.cards_done ? h('span', { className: 'mc-tag' }, h(Codicon, { name: 'check', size: '0.7rem' }), tr('{0} delivered', p.cards_done)) : null,
      meta ? h('span', { className: 'mc-tag' }, tr(meta.label)) : null
    )
  )
}

function ProjectsLanding({ overview, onNew }) {
  const { data, error, isLoading } = useProjects()
  const projects = data?.projects || []
  const busy = projects.filter(p => p.chat?.busy || p.cards_open).length

  return h(
    Fragment,
    null,
    h(
      'section',
      { className: 'mc-projects-hero' },
      h('div', null, h('div', { className: 'mc-greet mc-left' }, tr('{0}, {1}.', greeting(), titleCase(data?.human || overview?.human || ''))), h('div', { className: 'mc-sub mc-left' }, projects.length ? tr(busy ? '{0} projects · {1} with work in flight. Open one to talk to its manager.' : '{0} projects · all quiet. Open one to talk to its manager.', projects.length, busy) : tr('Create a project: a folder or repo, a crew, and a manager you talk to.'))),
      h(Button, { onClick: onNew }, h(Codicon, { name: 'add', size: '0.85rem' }), tr('New project'))
    ),
    h(
      'div',
      { className: 'mc-columns' },
      h(
        'section',
        { className: 'mc-col-main' },
        error
          ? h(ErrorState, { title: tr('Could not list projects'), description: errText(error) })
          : isLoading
            ? h('div', { className: 'mc-project-grid' }, [0, 1, 2].map(i => h(Skeleton, { key: i, style: { height: 132, borderRadius: 14 } })))
            : projects.length
              ? h('div', { className: 'mc-project-grid' }, projects.map(p => h(ProjectCard, { key: p.slug, p })))
              : h(Empty, { icon: 'folder-library', title: tr('No projects yet'), action: h(Button, { onClick: onNew, size: 'sm' }, tr('New project')) }, tr('A project pairs a folder or GitHub repo with a crew and a manager.'))
      ),
      h('aside', { className: 'mc-col-side' }, h(ServerCard, null))
    )
  )
}

function ProjectChat({ slug }) {
  const { data, error, isLoading } = useQuery({
    queryKey: [...KEY, 'project-chat', slug],
    queryFn: () => api(`/projects/${encodeURIComponent(slug)}/chat`),
    staleTime: Infinity,
    retry: false
  })

  if (error) {
    return h('div', { className: 'mc-center' }, h(ErrorState, { title: tr('This project has no manager chat yet'), description: errText(error) }))
  }

  if (isLoading || !data) {
    return h('div', { className: 'mc-center' }, h(Loader, { type: 'lemniscate-bloom' }))
  }

  return h(ChatView, { id: data.chat_id, key: data.chat_id, onBack: closeProject, project: true })
}

function ManagerPicker({ workers, value, onChange }) {
  return h(
    'label',
    { className: 'mc-field' },
    h('span', { className: 'mc-field-label' }, tr('Manager — the one you talk to')),
    h(
      Select,
      { value, onValueChange: onChange },
      h(SelectTrigger, { className: 'mc-select', 'aria-label': tr('Manager') }, h(SelectValue, null)),
      h(SelectContent, null, workers.map(w => h(SelectItem, { key: w.name, value: w.name }, `${workerLabel(w)}${isManager(w) ? tr(' · manager') : ''}`)))
    )
  )
}

// ── page shell ───────────────────────────────────────────────────────────────

function LiveBadge({ overview, fetching }) {
  useTick(5_000)
  const live = overview && overview.stats.running + overview.stats.queued > 0

  return h(
    Tip,
    { label: overview ? tr('Updated {0}', ago(overview.generated_at)) : tr('Connecting…') },
    h('span', { className: 'mc-live', 'data-live': live || undefined }, h('span', { className: 'mc-pulse', 'data-busy': fetching || undefined }), live ? tr('Live') : tr('Watching'))
  )
}

function MissionControlPage({ legacy = false }) {
  const board = useValue($board)
  const view = useValue($view)
  const project = useValue($project)
  const teamId = useValue($teamId)
  const chatId = useValue($chatId)
  const { data: overview, error, isLoading, isFetching } = useOverview(board)
  const scrollRef = useRef(null)
  const [newWs, setNewWs] = useState(false)
  const [editWs, setEditWs] = useState(false)
  const openTeam = id => {
    $chatId.set(null)
    $teamId.set(id)
    scrollRef.current?.scrollTo({ top: 0 })
  }

  useEffect(() => {
    if (legacy) {
      host.navigate(PATH)
    }
  }, [legacy])

  useEffect(() => {
    if (overview && board && overview.board !== board) {
      $board.set(overview.board)
    }
  }, [overview, board])

  const activeBoard = overview?.board || board
  const coding = overview?.workspace?.mode === 'coding'
  const inProject = Boolean(project)
  const projectViews = ['chat', 'home', ...(coding ? ['code'] : []), 'skills', 'workers']
  const landingViews = ['projects', 'skills', 'workers']
  const allowed = inProject ? projectViews : landingViews
  const shownView = teamId ? 'home' : allowed.includes(view) ? view : allowed[0]
  const LABELS = { chat: tr('Chat'), code: tr('Code'), home: tr('Teams'), projects: tr('Projects'), skills: tr('Skills'), workers: tr('Workers') }

  let body

  if (error && !overview) {
    body = h(
      'div',
      { className: 'mc-center' },
      h(ErrorState, {
        title: isMissingBackend(error) ? tr('The Projects backend is not enabled') : tr('Could not reach Projects'),
        description: isMissingBackend(error) ? tr('Run: hermes plugins enable mission-control') : errText(error)
      })
    )
  } else if (isLoading || !overview) {
    body = h('div', { className: 'mc-hero' }, h(Skeleton, { style: { height: 34, width: 320, margin: '0 auto' } }), h(Skeleton, { style: { height: 120, marginTop: 24, borderRadius: 20 } }))
  } else if (chatId) {
    body = h(ChatView, { id: chatId, key: chatId, onBack: () => $chatId.set(null) })
  } else if (teamId) {
    body = h(TeamDetail, { board: activeBoard, id: teamId, onBack: () => $teamId.set(null) })
  } else if (shownView === 'projects') {
    body = h(ProjectsLanding, { onNew: () => setNewWs(true), overview })
  } else if (shownView === 'chat') {
    body = h(ProjectChat, { key: project, slug: project })
  } else if (shownView === 'workers') {
    body = h(WorkersView, { overview })
  } else if (shownView === 'skills') {
    body = h(SkillsPanel, { overview })
  } else if (shownView === 'code') {
    body = h(CodeView, { key: activeBoard, overview })
  } else {
    body = h(Home, { onEditWorkspace: () => setEditWs(true), onNewWorkspace: () => setNewWs(true), onOpenTeam: openTeam, overview })
  }

  return h(
    'div',
    { className: 'mc-page', ref: scrollRef },
    h(
      'div',
      { className: 'mc-wrap' },
      h(
        'div',
        { className: 'mc-topbar' },
        h('button', { type: 'button', className: 'mc-brand', onClick: closeProject }, h(Codicon, { name: 'folder-library', size: '0.95rem' }), h('span', null, tr('Projects'))),
        inProject && overview?.workspace ? h('span', { className: 'mc-crumb' }, h(Codicon, { name: 'chevron-right', size: '0.75rem' }), overview.workspace.name) : h(LiveBadge, { fetching: isFetching, overview }),
        h('span', { className: 'mc-grow' }),
        inProject && overview ? h(WorkspaceSwitcher, { onNew: () => setNewWs(true), overview }) : null,
        h(SegmentedControl, {
          className: 'mc-nav',
          onChange: v => {
            $teamId.set(null)
            $chatId.set(null)
            $view.set(v)
            storage?.set('view', v)
          },
          options: allowed.map(id => ({ id, label: LABELS[id] })),
          sizing: 'content',
          value: shownView
        })
      ),
      body,
      overview ? h(NewWorkspaceDialog, { onClose: () => setNewWs(false), open: newWs, overview }) : null,
      overview ? h(WorkspaceSettingsDialog, { onClose: () => setEditWs(false), open: editWs, overview }) : null
    )
  )
}

function StatusChip() {
  const board = useValue($board)
  const { data } = useOverview(board, { background: true })
  const live = data ? data.stats.running + data.stats.queued : 0

  if (!live) {
    return null
  }

  return h(
    Tip,
    { label: tr(live === 1 ? '{0} team in flight — open Projects' : '{0} teams in flight — open Projects', live) },
    h(
      'button',
      { type: 'button', className: 'mc-status-chip', onClick: () => host.navigate(PATH) },
      h(Codicon, { name: 'folder-library', size: '0.7rem' }),
      h('span', null, live)
    )
  )
}

// ── styles ───────────────────────────────────────────────────────────────────

const CSS = `.mc-art-icon[data-kind=studio]{color:#8b5cf6;background:color-mix(in srgb,#8b5cf6 14%,transparent)}
.mc-art-thumb{width:30px;height:30px;flex:none;border-radius:8px;object-fit:cover;border:1px solid var(--ui-stroke-tertiary)}
.mc-chat-main{position:relative}
.mc-dropzone{position:absolute;inset:8px;z-index:5;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;border:2px dashed var(--ui-accent,#3b82f6);border-radius:12px;background:color-mix(in srgb,var(--ui-accent,#3b82f6) 8%,var(--ui-chat-surface-background,#fff));color:var(--ui-text-primary);font-weight:500;pointer-events:none}
.mc-attach-row{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:6px}
.mc-attach{display:inline-flex;align-items:center;gap:6px;max-width:220px;height:30px;padding:0 4px 0 4px;border-radius:8px;border:1px solid var(--ui-stroke-tertiary);background:var(--ui-widget-surface-background);font-size:12px}
.mc-attach img{width:22px;height:22px;object-fit:cover;border-radius:4px}
.mc-attach[data-status=error]{border-color:var(--ui-red,#ef4444);color:var(--ui-red,#ef4444)}
.mc-attach button{display:grid;place-items:center;width:20px;height:20px;border:0;border-radius:5px;background:transparent;color:var(--ui-text-tertiary);cursor:pointer}
.mc-msg[data-me] .mc-msg-files{justify-content:flex-end}
.mc-msg-files{display:flex;flex-wrap:wrap;gap:6px;margin:2px 0 4px}
.mc-msg-file{display:inline-flex;align-items:center;gap:6px;max-width:240px;padding:6px 8px;border-radius:10px;border:1px solid var(--ui-stroke-tertiary);background:var(--ui-widget-surface-background);color:var(--ui-text-primary);text-decoration:none;font-size:12px}
.mc-msg-file img{display:block;max-width:220px;max-height:160px;border-radius:6px;object-fit:cover}
.mc-msg-file:has(img){padding:3px}
.mc-provider select{border:0;background:transparent;color:inherit;font:inherit;font-size:inherit;padding:0 2px;cursor:pointer;outline:none}.mc-provider{padding-right:4px}
/* The Webapp turns text selection off app-wide (desktop-app feel); boards are documents, so let
   people select and copy everything except the controls themselves. */
.mc-page,.mc-page *{-webkit-user-select:text;user-select:text}
.mc-page :is(button,[role=button],summary,select,.mc-chip,.mc-lib-row,.mc-ln,.mc-diff-sign){-webkit-user-select:none;user-select:none}
.mc-page .mc-bubble *,.mc-page .mc-wcard-title{-webkit-user-select:text;user-select:text}
.mc-session{display:flex;flex-direction:column;gap:8px}
.mc-session-pick{font:inherit;font-size:11px;padding:2px 6px;border-radius:6px;border:1px solid var(--ui-stroke-tertiary);background:var(--ui-widget-surface-background);color:var(--ui-text-primary)}
.mc-session-stats{display:flex;flex-wrap:wrap;gap:4px 12px;font-size:11.5px;color:var(--ui-text-secondary)}
.mc-session-stats b{color:var(--ui-text-primary);font-weight:600}
.mc-session-steps{display:flex;flex-direction:column;gap:6px;max-height:560px;overflow-y:auto;padding-right:4px}
.mc-step{font-size:12px;min-width:0}
.mc-step>summary{display:flex;align-items:center;gap:6px;cursor:pointer;list-style:none;min-width:0;color:var(--ui-text-secondary);padding:3px 0}
.mc-step>summary::-webkit-details-marker{display:none}
.mc-step .mc-pre{margin-top:4px;max-height:320px;overflow:auto}
.mc-step-tool[data-error]>summary{color:var(--ui-red,#ef4444)}
.mc-step-tool>summary b{font-weight:600;color:var(--ui-text-primary);flex:none}
.mc-step-label{font-size:10.5px;text-transform:uppercase;letter-spacing:.04em;color:var(--ui-text-quaternary);margin-top:6px}
.mc-step-say{padding:8px 10px;border-radius:10px;background:var(--ui-bg-quaternary)}
.mc-step-think .mc-step-thinktext{margin:4px 0 2px 4px;padding-left:10px;border-left:2px solid var(--ui-stroke-tertiary);color:var(--ui-text-tertiary);white-space:pre-wrap;max-height:260px;overflow:auto}
.mc-art-top{display:flex;align-items:center;gap:10px;margin:18px 0 10px}
.mc-art-h1{font-size:22px;font-weight:600;margin:0}
.mc-art-filters{display:flex;align-items:center;flex-wrap:wrap;gap:6px;margin-bottom:14px}
.mc-art-filters .mc-grow{min-width:8px}
.mc-art-group{margin-bottom:16px}
.mc-art-group-head{display:flex;align-items:center;gap:8px;margin:0 0 6px}
.mc-art-toggle{display:inline-flex;align-items:center;gap:6px;border:0;background:transparent;color:var(--ui-text-primary);font:inherit;font-size:14px;cursor:pointer;padding:2px 0}
.mc-art-list{display:flex;flex-direction:column;padding:4px}
.mc-art-row{display:flex;align-items:flex-start;gap:10px;padding:9px 10px;border-radius:10px}
.mc-art-row+.mc-art-row{border-top:1px solid var(--ui-stroke-quaternary,var(--ui-stroke-tertiary))}
.mc-art-row:hover{background:var(--ui-bg-quaternary)}
.mc-art-row[data-broken]{opacity:.6}
.mc-art-icon{display:grid;place-items:center;width:30px;height:30px;flex:none;border-radius:8px;background:var(--ui-bg-quaternary);color:var(--ui-text-secondary)}
.mc-art-icon[data-kind=slides]{color:#f4b400;background:color-mix(in srgb,#f4b400 14%,transparent)}
.mc-art-icon[data-kind=doc]{color:#4285f4;background:color-mix(in srgb,#4285f4 14%,transparent)}
.mc-art-icon[data-kind=sheet]{color:#0f9d58;background:color-mix(in srgb,#0f9d58 14%,transparent)}
.mc-art-title{display:block;font-weight:500;color:var(--ui-text-primary);text-decoration:none;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mc-art-title:hover{text-decoration:underline}
.mc-art-meta{display:flex;flex-wrap:wrap;gap:2px 10px;font-size:11.5px;color:var(--ui-text-tertiary);margin-top:1px}
.mc-art-sources{display:flex;flex-wrap:wrap;gap:4px;margin-top:5px}
.mc-art-sources{min-width:0}.mc-art-sources .mc-chip{max-width:min(320px,100%);min-width:0;overflow:hidden}.mc-art-sources .mc-chip .mc-ellipsis{min-width:0}
.mc-art-open{display:inline-flex;align-items:center;gap:4px;flex:none;height:24px;padding:0 8px;border-radius:6px;font-size:12px;color:var(--ui-text-secondary);text-decoration:none}
.mc-art-open:hover{background:var(--ui-bg-quaternary);color:var(--ui-text-primary)}
@media (max-width:760px){.mc-art-row{flex-wrap:wrap}.mc-art-row>.mc-grow{flex-basis:calc(100% - 44px)}.mc-art-open{margin-left:40px}}

.mc-page{height:100%;overflow-y:auto;overflow-x:hidden;color:var(--ui-text-primary);background:var(--ui-surface-background,transparent);scrollbar-gutter:stable}
.mc-wrap{max-width:1200px;margin:0 auto;padding:12px 28px 64px}
.mc-topbar{position:sticky;top:0;z-index:5;display:flex;align-items:center;gap:10px;min-height:44px;margin:0 -28px;padding:6px 28px;background:color-mix(in srgb,var(--ui-surface-background,var(--ui-bg-editor)) 86%,transparent);backdrop-filter:blur(10px)}
.mc-brand{display:inline-flex;align-items:center;gap:7px;border:0;background:none;padding:0;font:inherit;font-size:13px;font-weight:600;color:var(--ui-text-primary);cursor:pointer}
.mc-brand .codicon{color:var(--ui-accent)}
.mc-live{display:inline-flex;align-items:center;gap:6px;font-size:11px;color:var(--ui-text-tertiary)}
.mc-pulse{width:6px;height:6px;border-radius:50%;background:var(--ui-text-quaternary)}
.mc-live[data-live] .mc-pulse{background:var(--ui-green,#22c55e);animation:mc-ping 1.8s ease-out infinite}
.mc-live[data-live]{color:var(--ui-text-secondary)}
@keyframes mc-ping{0%{box-shadow:0 0 0 0 color-mix(in srgb,var(--ui-green,#22c55e) 55%,transparent)}80%,100%{box-shadow:0 0 0 6px transparent}}
.mc-grow{flex:1 1 auto;min-width:0}
.mc-minw0{min-width:0}
.mc-faint{color:var(--ui-text-tertiary);font-size:11.5px}
.mc-muted{color:var(--ui-text-quaternary)}
.mc-small{font-size:11.5px}
.mc-inline{display:inline-flex;align-items:center;gap:4px}
.mc-row{display:flex;align-items:center;gap:6px}
.mc-ellipsis{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mc-mono,.mc-key{font-family:var(--font-mono,ui-monospace,monospace);font-size:11px}
.mc-wrap-any{word-break:break-all}
.mc-key{padding:1px 5px;border-radius:4px;background:var(--ui-bg-quaternary);color:var(--ui-text-secondary)}
.mc-center{display:grid;place-items:center;min-height:320px}
.mc-error-text{color:var(--ui-red,#ef4444)}
.mc-link{border:0;background:none;padding:0;font:inherit;color:inherit;cursor:pointer;text-align:left}
.mc-link:hover{color:var(--ui-accent);text-decoration:underline;text-underline-offset:2px}
.mc-avatar{position:relative;display:inline-flex;flex-shrink:0;border-radius:50%;overflow:visible}
.mc-avatar>img,.mc-avatar>svg{width:100%;height:100%;border-radius:50%}
.mc-avatar[data-ring]::after{content:"";position:absolute;inset:-2px;border-radius:50%;box-shadow:0 0 0 1.5px var(--mc-ring)}
.mc-avatar[data-ring=live]{--mc-ring:var(--ui-accent)}
.mc-avatar[data-ring=live]::after{animation:mc-ring 2s ease-in-out infinite}
.mc-avatar[data-ring=warn]{--mc-ring:var(--ui-yellow,#eab308)}
@keyframes mc-ring{50%{box-shadow:0 0 0 2.5px color-mix(in srgb,var(--mc-ring) 35%,transparent)}}
.mc-dot{display:inline-block;width:7px;height:7px;border-radius:50%;flex-shrink:0;background:var(--ui-text-quaternary)}
.mc-dot[data-tone=live]{background:var(--ui-accent)}
.mc-dot[data-tone=good]{background:var(--ui-green,#22c55e)}
.mc-dot[data-tone=warn]{background:var(--ui-yellow,#eab308)}
.mc-dot[data-pulse]{animation:mc-blink 1.4s ease-in-out infinite}
@keyframes mc-blink{50%{opacity:.35}}
.mc-pill{display:inline-flex;align-items:center;gap:5px;height:20px;padding:0 8px;border-radius:999px;font-size:11px;font-weight:500;white-space:nowrap;background:var(--ui-bg-quaternary);color:var(--ui-text-secondary)}
.mc-pill[data-tone=live]{background:color-mix(in srgb,var(--ui-accent) 14%,transparent);color:var(--ui-accent)}
.mc-pill[data-tone=good]{background:color-mix(in srgb,var(--ui-green,#22c55e) 14%,transparent);color:color-mix(in srgb,var(--ui-green,#22c55e) 80%,var(--ui-text-primary))}
.mc-pill[data-tone=warn]{background:color-mix(in srgb,var(--ui-yellow,#eab308) 18%,transparent);color:color-mix(in srgb,var(--ui-yellow,#eab308) 70%,var(--ui-text-primary))}
.mc-pill .mc-spin{font-size:10px;line-height:1}
.mc-hero{max-width:780px;margin:44px auto 0;text-align:center}
.mc-greet{font-size:30px;line-height:1.15;font-weight:600;letter-spacing:-.025em}
.mc-sub{margin-top:8px;font-size:13.5px;color:var(--ui-text-tertiary)}
.mc-left{text-align:left}
.mc-composer{position:relative;margin-top:26px;text-align:left;border-radius:22px;padding:14px 14px 10px 18px;background:var(--ui-bg-card,var(--ui-bg-elevated));box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ui-stroke-secondary) 55%,transparent),0 12px 40px -18px rgba(0,0,0,.28);transition:box-shadow .15s}
.mc-composer:focus-within{box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ui-accent) 70%,transparent),0 12px 40px -18px rgba(0,0,0,.32)}
.mc-composer[data-busy]{opacity:.85}
.mc-goal{display:block;width:100%;resize:none;border:0;outline:0;background:transparent;font:inherit;font-size:15.5px;line-height:23px;color:var(--ui-text-primary);min-height:46px;max-height:240px;padding:2px 0}
.mc-goal::placeholder{color:var(--ui-text-quaternary)}
.mc-composer-foot{display:flex;align-items:flex-end;gap:10px;margin-top:8px}
.mc-foot-left{flex:1 1 auto;display:flex;flex-wrap:wrap;align-items:center;gap:6px;min-width:0}
.mc-foot-right{display:flex;align-items:center;gap:6px;flex-shrink:0}
.mc-foot-label{font-size:11px;color:var(--ui-text-quaternary);margin-right:2px}
.mc-chip{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px 0 4px;border:0;border-radius:999px;font:inherit;font-size:12px;cursor:pointer;background:var(--ui-bg-quaternary);color:var(--ui-text-secondary);transition:background .12s,color .12s,box-shadow .12s}
.mc-chip:hover{background:var(--chrome-action-hover);color:var(--ui-text-primary)}
.mc-chip[data-on=true]{background:color-mix(in srgb,var(--ui-accent) 13%,transparent);color:var(--ui-text-primary);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ui-accent) 45%,transparent)}
.mc-chip[data-on=false]{opacity:.62}
.mc-chip[data-on=false]:hover{opacity:1}
.mc-chip-ghost{padding:0 10px;background:transparent;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ui-stroke-secondary) 55%,transparent)}
.mc-chip-ghost[data-on=false]{opacity:1}
.mc-send{display:inline-grid;place-items:center;width:34px;height:34px;border:0;border-radius:50%;cursor:pointer;background:var(--ui-text-primary);color:var(--ui-bg-editor,var(--ui-surface-background,#fff));transition:transform .12s,opacity .12s}
.mc-send:hover:not(:disabled){transform:translateY(-1px)}
.mc-send:disabled{opacity:.25;cursor:default}
.mc-composer-status{margin-top:8px;font-size:11.5px;color:var(--ui-text-tertiary)}
.mc-subgoals{display:flex;flex-direction:column;gap:8px;margin:8px 0 2px;padding-top:10px;border-top:1px dashed color-mix(in srgb,var(--ui-stroke-secondary) 60%,transparent)}
.mc-subgoal{display:flex;gap:8px;align-items:flex-start}
.mc-subgoal .mc-avatar{margin-top:5px}
.mc-subgoal-fields{flex:1;min-width:0}
.mc-subgoal-body{margin:4px 2px 0;font-size:11.5px;line-height:1.45;color:var(--ui-text-tertiary)}
.mc-suggest{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin-top:14px}
.mc-suggestion{display:inline-flex;align-items:center;gap:7px;height:32px;padding:0 13px;border:0;border-radius:999px;font:inherit;font-size:12.5px;cursor:pointer;color:var(--ui-text-secondary);background:transparent;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ui-stroke-secondary) 55%,transparent);transition:background .12s,color .12s}
.mc-suggestion:hover{background:var(--chrome-action-hover);color:var(--ui-text-primary)}
.mc-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin:40px 0 26px}
.mc-stat{padding:12px 14px;border-radius:14px;background:var(--ui-bg-card,var(--ui-bg-elevated));box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ui-stroke-secondary) 40%,transparent)}
.mc-stat-label{display:flex;align-items:center;gap:6px;font-size:11.5px;color:var(--ui-text-tertiary)}
.mc-stat-value{margin-top:4px;font-size:24px;font-weight:600;letter-spacing:-.02em;font-variant-numeric:tabular-nums}
.mc-stat[data-tone=live] .mc-stat-value{color:var(--ui-accent)}
.mc-stat[data-tone=good] .mc-stat-value{color:color-mix(in srgb,var(--ui-green,#22c55e) 85%,var(--ui-text-primary))}
.mc-stat[data-tone=warn] .mc-stat-value{color:color-mix(in srgb,var(--ui-yellow,#eab308) 80%,var(--ui-text-primary))}
.mc-columns{display:grid;grid-template-columns:minmax(0,1fr) 330px;gap:24px;align-items:start}
.mc-section-head{display:flex;align-items:center;gap:8px;min-height:30px;margin-bottom:10px}
.mc-section-head h2{margin:0;font-size:13px;font-weight:600}
.mc-section-tools{margin-left:auto;display:flex;align-items:center;gap:6px}
.mc-count{min-width:18px;padding:1px 6px;border-radius:999px;font-size:10.5px;text-align:center;font-variant-numeric:tabular-nums;background:var(--ui-bg-quaternary);color:var(--ui-text-tertiary)}
.mc-card{border-radius:14px;background:var(--ui-bg-card,var(--ui-bg-elevated));box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ui-stroke-secondary) 42%,transparent)}
.mc-team-list{display:flex;flex-direction:column;gap:10px}
.mc-team{display:flex;flex-direction:column;gap:9px;width:100%;padding:13px 15px;border:0;font:inherit;text-align:left;color:inherit;cursor:pointer;transition:box-shadow .15s,transform .15s}
.mc-team:hover{transform:translateY(-1px);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ui-stroke-secondary) 75%,transparent),0 10px 28px -18px rgba(0,0,0,.35)}
.mc-team[data-state=running]{box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ui-accent) 40%,transparent)}
.mc-team[data-state=blocked]{box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ui-yellow,#eab308) 50%,transparent)}
.mc-team-top{display:flex;align-items:center;gap:8px}
.mc-team-phase{font-size:11.5px;color:var(--ui-text-secondary)}
.mc-team-title{font-size:13.5px;line-height:1.4;font-weight:500;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.mc-team-foot{display:flex;align-items:center;gap:8px;min-width:0}
.mc-team-now{font-size:11.5px;color:var(--ui-text-tertiary);min-width:0}
.mc-stack{display:inline-flex;padding-left:4px}
.mc-stack .mc-avatar{margin-left:-5px;box-shadow:0 0 0 2px var(--ui-bg-card,var(--ui-bg-elevated));border-radius:50%}
.mc-seg{display:flex;gap:3px}
.mc-seg>span{flex:1;height:4px;border-radius:2px;background:var(--ui-bg-quaternary)}
.mc-seg>span[data-tone=good]{background:var(--ui-green,#22c55e)}
.mc-seg>span[data-tone=warn]{background:var(--ui-yellow,#eab308)}
.mc-seg>span[data-tone=live]{background:linear-gradient(90deg,var(--ui-accent) 0%,color-mix(in srgb,var(--ui-accent) 35%,transparent) 50%,var(--ui-accent) 100%);background-size:200% 100%;animation:mc-flow 1.6s linear infinite}
@keyframes mc-flow{to{background-position:-200% 0}}
.mc-rail{padding:6px}
.mc-wrow{display:flex;align-items:center;gap:10px;padding:8px;border-radius:10px}
.mc-wrow[data-live]{background:color-mix(in srgb,var(--ui-accent) 6%,transparent)}
.mc-wrow-text{min-width:0;flex:1}
.mc-wrow-name{display:flex;align-items:center;gap:6px;font-size:12.5px;font-weight:500}
.mc-wrow-sub{font-size:11.5px;color:var(--ui-text-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mc-empty{display:flex;flex-direction:column;align-items:center;gap:6px;padding:36px 16px;text-align:center;color:var(--ui-text-tertiary)}
.mc-empty .codicon{color:var(--ui-text-quaternary)}
.mc-empty-title{font-size:12.5px;font-weight:500;color:var(--ui-text-secondary)}
.mc-empty-body{font-size:11.5px;max-width:320px}
.mc-team-detail{padding-top:4px}
.mc-detail-top{display:flex;align-items:center;gap:8px;margin:2px 0 10px}
.mc-team-header{margin-bottom:18px}
.mc-team-header-row{display:flex;align-items:center;gap:8px;margin-bottom:8px}
.mc-team-goal{margin:0 0 12px;font-size:20px;line-height:1.35;font-weight:600;letter-spacing:-.015em}
.mc-detail-grid{display:grid;grid-template-columns:minmax(0,1fr) 380px;gap:20px;align-items:start}
.mc-detail-main{display:flex;flex-direction:column;gap:16px;min-width:0}
.mc-detail-side{position:sticky;top:56px}
.mc-pipe{display:grid;grid-template-columns:minmax(0,1.25fr) 26px minmax(0,1fr) 26px minmax(0,1fr);align-items:center;gap:6px}
.mc-pipe-col{display:flex;flex-direction:column;gap:8px;min-width:0}
.mc-pipe-label{font-size:11px;font-weight:500;letter-spacing:.02em;color:var(--ui-text-tertiary);padding-left:2px}
.mc-pipe-arrow{position:relative;display:grid;place-items:center;height:24px;color:var(--ui-text-quaternary)}
.mc-pipe-arrow>span{position:absolute;left:0;right:8px;top:50%;height:1px;background:currentColor;opacity:.6}
.mc-pipe-arrow .codicon{position:absolute;right:-4px}
.mc-pipe-arrow[data-done]{color:var(--ui-green,#22c55e)}
.mc-node{display:flex;flex-direction:column;gap:6px;width:100%;padding:10px 11px;border:0;border-radius:12px;font:inherit;text-align:left;color:inherit;cursor:pointer;background:var(--ui-bg-card,var(--ui-bg-elevated));box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ui-stroke-secondary) 45%,transparent),inset 3px 0 0 0 var(--mc-node,transparent);transition:box-shadow .12s,transform .12s}
.mc-node:hover{transform:translateY(-1px)}
.mc-node[data-tone=live]{--mc-node:var(--ui-accent)}
.mc-node[data-tone=good]{--mc-node:var(--ui-green,#22c55e)}
.mc-node[data-tone=warn]{--mc-node:var(--ui-yellow,#eab308)}
.mc-node[data-selected]{box-shadow:inset 0 0 0 1.5px var(--ui-accent),inset 3px 0 0 0 var(--mc-node,transparent)}
.mc-node-head{display:flex;align-items:center;gap:6px;min-width:0}
.mc-node-who{font-size:11.5px;font-weight:500;color:var(--ui-text-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mc-node-title{font-size:12.5px;line-height:1.35;font-weight:500;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.mc-node-sum{font-size:11.5px;line-height:1.45;color:var(--ui-text-tertiary);display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.mc-node-meta{font-size:10.5px;color:var(--ui-text-quaternary)}
.mc-detail{padding:14px 16px}
.mc-detail-head{display:flex;align-items:center;gap:10px;margin-bottom:6px}
.mc-detail-title{font-size:13.5px;font-weight:600;line-height:1.35}
.mc-block{margin-top:12px}
.mc-block-label{font-size:11px;font-weight:600;letter-spacing:.02em;color:var(--ui-text-tertiary);margin-bottom:6px;cursor:default}
.mc-details>summary{cursor:pointer;list-style:none}
.mc-details>summary::before{content:"▸";display:inline-block;width:12px;transition:transform .12s}
.mc-details[open]>summary::before{transform:rotate(90deg)}
.mc-pre{margin:0;padding:10px 12px;border-radius:10px;font-family:var(--font-mono,ui-monospace,monospace);font-size:11px;line-height:1.5;white-space:pre-wrap;word-break:break-word;background:var(--ui-bg-quaternary);color:var(--ui-text-secondary)}
.mc-log{max-height:300px;overflow:auto}
.mc-md{font-size:13px;line-height:1.55;min-width:0;overflow-wrap:anywhere}
.mc-md p{margin:0 0 .5em}
.mc-md>*:last-child,.mc-md>*>*:last-child{margin-bottom:0}
.mc-list{margin:2px 0;padding-left:18px}
.mc-list li{margin:2px 0}
.mc-kv{display:grid;grid-template-columns:minmax(90px,max-content) minmax(0,1fr);gap:4px 12px;margin:0;font-size:12px;line-height:1.45}
.mc-kv>dt{color:var(--ui-text-tertiary);text-transform:capitalize}
.mc-kv>dd{margin:0;min-width:0;overflow-wrap:anywhere}
div.mc-kv{display:flex;flex-direction:column;gap:6px}
.mc-kv .mc-kv,.mc-thread .mc-kv{grid-template-columns:minmax(0,1fr);gap:1px}
.mc-kv .mc-kv>dt,.mc-thread .mc-kv>dt{margin-top:5px;font-size:10.5px;font-weight:500;letter-spacing:.02em}
.mc-kv .mc-kv>dt:first-child,.mc-thread .mc-kv>dt:first-child{margin-top:0}
.mc-artifacts{display:flex;flex-wrap:wrap;gap:6px}
.mc-artifact{display:inline-flex;align-items:center;gap:5px;padding:3px 8px;border-radius:6px;font-size:11.5px;background:var(--ui-bg-quaternary);color:var(--ui-text-secondary)}
.mc-final{padding:16px 18px;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ui-green,#22c55e) 40%,transparent)}
.mc-final-head{display:flex;align-items:center;gap:8px;font-size:12.5px;font-weight:600;margin-bottom:8px}
.mc-final-head .codicon{color:var(--ui-green,#22c55e)}
.mc-final-summary{font-size:13px;line-height:1.55;color:var(--ui-text-secondary)}
.mc-final-doc{margin-top:12px;padding-top:12px;border-top:1px solid color-mix(in srgb,var(--ui-stroke-secondary) 40%,transparent)}
.mc-final-doc .mc-faint{margin-bottom:8px}
.mc-thread{display:flex;flex-direction:column;height:calc(100vh - 236px);min-height:440px;max-height:920px;overflow:hidden}
.mc-thread-head{display:flex;align-items:center;gap:7px;padding:12px 14px;font-size:12.5px;font-weight:600;border-bottom:1px solid color-mix(in srgb,var(--ui-stroke-secondary) 35%,transparent)}
.mc-thread-list{flex:1;overflow-y:auto;padding:12px 14px;display:flex;flex-direction:column;gap:12px}
.mc-msg{display:flex;gap:8px;align-items:flex-start;max-width:100%}
.mc-msg[data-me]{flex-direction:row-reverse}
.mc-msg-col{min-width:0;max-width:calc(100% - 30px);display:flex;flex-direction:column;gap:3px}
.mc-msg[data-me] .mc-msg-col{align-items:flex-end}
.mc-msg-meta{display:flex;align-items:center;gap:6px;font-size:11.5px;color:var(--ui-text-tertiary);flex-wrap:wrap}
.mc-msg-meta b{font-weight:600;color:var(--ui-text-secondary)}
.mc-to{font-size:11px;color:var(--ui-accent)}
.mc-bubble{padding:8px 11px;border-radius:12px;border-top-left-radius:4px;background:var(--ui-bg-quaternary);min-width:0;max-width:100%}
.mc-msg[data-me] .mc-bubble{border-top-left-radius:12px;border-top-right-radius:4px;background:var(--ui-chat-bubble-background,color-mix(in srgb,var(--ui-accent) 12%,transparent))}
.mc-bubble .mc-md{font-size:12.5px}
.mc-bb{display:flex;gap:8px;align-items:flex-start}
.mc-bb-body{flex:1;min-width:0}
.mc-bb-value{margin-top:5px;padding:8px 10px;border-radius:10px;background:color-mix(in srgb,var(--ui-bg-quaternary) 70%,transparent);font-size:12px}
.mc-bb-value>summary{cursor:pointer;font-size:11px;color:var(--ui-text-tertiary);margin:-2px 0}
.mc-bb-value[open]>summary{margin-bottom:6px}
.mc-thread-compose{display:flex;flex-direction:column;gap:6px;padding:10px 12px 12px;border-top:1px solid color-mix(in srgb,var(--ui-stroke-secondary) 35%,transparent)}
.mc-thread-input{display:flex;gap:6px;align-items:flex-end}
.mc-thread-input textarea{flex:1;min-height:40px;max-height:140px;resize:none;font-size:12.5px}
.mc-select{min-width:140px}
.mc-select-sm{height:28px;min-width:0;width:auto;gap:6px;font-size:12px}
.mc-field{display:flex;flex-direction:column;gap:5px;min-width:0}
.mc-field-label{font-size:11.5px;font-weight:500;color:var(--ui-text-secondary)}
.mc-popover{display:flex;flex-direction:column;gap:10px}
.mc-pop-title{font-size:12.5px;font-weight:600}
.mc-pop-head{padding:8px 10px 4px}
.mc-pop-hint{padding:6px 12px;font-size:11.5px;line-height:1.45;color:var(--ui-text-tertiary)}
.mc-pop-hint-flush{padding:0;margin:0}
.mc-pop-list{max-height:300px;overflow-y:auto;padding:4px 6px 8px}
.mc-skill-row{display:flex;gap:9px;align-items:flex-start;padding:6px 6px;border-radius:7px;cursor:pointer}
.mc-skill-row:hover{background:var(--chrome-action-hover)}
.mc-skill-row button[role=checkbox]{margin-top:2px}
.mc-skill-text{display:flex;flex-direction:column;min-width:0;gap:1px}
.mc-skill-name{display:flex;align-items:center;gap:6px;font-size:12px;font-weight:500}
.mc-skill-cat{font-size:10.5px;font-weight:400;color:var(--ui-text-quaternary)}
.mc-skill-desc{font-size:11px;line-height:1.4;color:var(--ui-text-tertiary);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.mc-form{display:flex;flex-direction:column;gap:14px;padding:4px 0}
.mc-form-row{display:flex;gap:12px;align-items:flex-end}
.mc-packs{display:flex;flex-wrap:wrap;gap:6px;margin:4px 0}
.mc-checklist{display:flex;flex-direction:column;gap:6px}
.mc-checklist-list{max-height:260px;overflow-y:auto;padding:2px;border-radius:10px;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ui-stroke-secondary) 40%,transparent)}
.mc-workers-intro{display:flex;flex-direction:column;align-items:flex-start;gap:6px;margin:26px 0 22px}
.mc-workers-intro .mc-sub{margin:0 0 8px;max-width:620px}
.mc-h1{margin:0;font-size:24px;font-weight:600;letter-spacing:-.02em}
.mc-wgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(290px,1fr));gap:12px}
.mc-worker{display:flex;flex-direction:column;gap:10px;padding:14px 16px}
.mc-worker[data-live]{box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ui-accent) 40%,transparent)}
.mc-worker-head{display:flex;align-items:center;gap:11px}
.mc-worker-name{font-size:14px;font-weight:600}
.mc-worker-desc{margin:0;font-size:12.5px;line-height:1.5;color:var(--ui-text-secondary);min-height:36px}
.mc-tags{display:flex;flex-wrap:wrap;gap:5px}
.mc-tag{display:inline-flex;align-items:center;gap:4px;height:22px;padding:0 8px;border-radius:6px;font-size:11px;background:var(--ui-bg-quaternary);color:var(--ui-text-secondary)}
.mc-preloaded{display:flex;flex-wrap:wrap;align-items:center;gap:5px}
.mc-worker-actions{display:flex;gap:6px;margin-top:auto;padding-top:2px}
.mc-status-chip{display:inline-flex;align-items:center;gap:4px;height:100%;padding:0 6px;border:0;background:none;font:inherit;font-size:11px;font-variant-numeric:tabular-nums;color:var(--ui-accent);cursor:pointer}
.mc-status-chip:hover{background:var(--chrome-action-hover)}
.mc-pad{padding:12px}
.mc-chip-xs{height:24px;font-size:11px;padding:0 8px}
.mc-ws-trigger{max-width:240px}
.mc-ws-item{display:inline-flex;align-items:center;gap:7px}
.mc-ws-mode{font-size:10.5px;padding:0 6px;border-radius:4px;background:var(--ui-bg-quaternary);color:var(--ui-text-tertiary)}
.mc-ws-banner{display:inline-flex;align-items:center;flex-wrap:wrap;justify-content:center;gap:7px;margin-top:14px;padding:4px 6px 4px 12px;border-radius:999px;font-size:12px;color:var(--ui-text-secondary);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ui-stroke-secondary) 50%,transparent)}
.mc-ws-banner .codicon{color:var(--ui-accent)}
.mc-ws-banner b{font-weight:600;color:var(--ui-text-primary)}
.mc-form-scroll{max-height:min(64vh,640px);overflow-y:auto;padding-right:4px}
.mc-mode-cards{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.mc-mode-card{display:flex;flex-direction:column;gap:5px;padding:12px 14px;border:0;border-radius:12px;font:inherit;text-align:left;cursor:pointer;color:var(--ui-text-secondary);background:transparent;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ui-stroke-secondary) 55%,transparent);transition:box-shadow .12s,background .12s}
.mc-mode-card:hover{background:var(--chrome-action-hover)}
.mc-mode-card[data-on=true]{background:color-mix(in srgb,var(--ui-accent) 9%,transparent);box-shadow:inset 0 0 0 1.5px var(--ui-accent);color:var(--ui-text-primary)}
.mc-mode-card-head{display:flex;align-items:center;gap:7px;font-size:13px;font-weight:600;color:var(--ui-text-primary)}
.mc-mode-card-body{font-size:11.5px;line-height:1.45}
.mc-repo-list{max-height:200px}
.mc-repo-row{display:flex;align-items:center;gap:8px;width:100%;padding:7px 9px;border:0;border-radius:7px;font:inherit;font-size:12px;text-align:left;cursor:pointer;background:transparent;color:inherit;min-width:0}
.mc-repo-row:hover{background:var(--chrome-action-hover)}
.mc-repo-row[data-on]{background:color-mix(in srgb,var(--ui-accent) 13%,transparent);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ui-accent) 45%,transparent)}
.mc-repo-name{font-weight:500;white-space:nowrap}
.mc-repo-row>.mc-faint:last-child{white-space:nowrap;flex-shrink:0}
.mc-codepage{padding-top:14px}
.mc-code-top{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:16px}
.mc-code-top .mc-h1{font-size:20px;margin-right:4px}
.mc-code-grid{display:grid;grid-template-columns:320px minmax(0,1fr);gap:16px;align-items:start}
.mc-branches{position:sticky;top:56px;overflow:hidden}
.mc-branch-list{display:flex;flex-direction:column;gap:2px;padding:6px;max-height:calc(100vh - 220px);overflow-y:auto}
.mc-branch{display:flex;flex-direction:column;gap:5px;width:100%;padding:9px 10px;border:0;border-radius:10px;font:inherit;text-align:left;cursor:pointer;background:transparent;color:inherit}
.mc-branch:hover{background:var(--chrome-action-hover)}
.mc-branch[data-on]{background:color-mix(in srgb,var(--ui-accent) 10%,transparent);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ui-accent) 40%,transparent)}
.mc-branch-top{display:flex;align-items:center;gap:7px;min-width:0}
.mc-branch-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11.5px}
.mc-branch-task{font-size:11.5px;color:var(--ui-text-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mc-branch-meta{display:flex;align-items:center;gap:5px}
.mc-ab{font-size:10.5px;font-family:var(--font-mono,ui-monospace,monospace);padding:1px 6px;border-radius:4px;background:var(--ui-bg-quaternary);color:var(--ui-text-secondary)}
.mc-ab[data-k=ahead]{color:color-mix(in srgb,var(--ui-green,#22c55e) 85%,var(--ui-text-primary))}
.mc-ab[data-k=dirty]{color:color-mix(in srgb,var(--ui-yellow,#eab308) 80%,var(--ui-text-primary))}
.mc-ab[data-k=pr]{color:var(--ui-accent)}
.mc-code-main{display:flex;flex-direction:column;gap:12px;min-width:0}
.mc-branch-head{padding:12px 14px;display:flex;flex-direction:column;gap:6px}
.mc-branch-title{font-size:13px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.mc-pr{display:flex;align-items:center;gap:8px}
.mc-pr-reason{max-width:340px;text-align:right}
.mc-commits{display:flex;flex-direction:column;gap:3px;margin-top:4px}
.mc-commit{display:flex;align-items:center;gap:8px;font-size:12px;min-width:0}
.mc-diff-file{overflow:hidden}
.mc-diff-head{display:flex;align-items:center;gap:8px;width:100%;padding:9px 12px;border:0;font:inherit;font-size:12px;text-align:left;cursor:pointer;color:inherit;background:color-mix(in srgb,var(--ui-bg-quaternary) 60%,transparent)}
.mc-diffstat{display:inline-flex;gap:6px;font-family:var(--font-mono,ui-monospace,monospace);font-size:11px}
.mc-diffstat [data-k=add]{color:color-mix(in srgb,var(--ui-green,#22c55e) 85%,var(--ui-text-primary))}
.mc-diffstat [data-k=del]{color:var(--ui-red,#ef4444)}
.mc-diff-body{overflow-x:auto;font-family:var(--font-mono,ui-monospace,monospace);font-size:11.5px;line-height:1.55}
.mc-diff-row{display:grid;grid-template-columns:44px 44px 16px minmax(0,1fr);min-width:max-content}
.mc-diff-row[data-k=add]{background:var(--ui-diff-add-background,color-mix(in srgb,var(--ui-green,#22c55e) 12%,transparent))}
.mc-diff-row[data-k=del]{background:var(--ui-diff-remove-background,color-mix(in srgb,var(--ui-red,#ef4444) 12%,transparent))}
.mc-diff-row[data-k=hunk]{background:color-mix(in srgb,var(--ui-accent) 7%,transparent);color:var(--ui-text-tertiary)}
.mc-diff-row[data-k=add] .mc-diff-sign{color:var(--ui-diff-add-foreground,var(--ui-green,#22c55e))}
.mc-diff-row[data-k=del] .mc-diff-sign{color:var(--ui-diff-remove-foreground,var(--ui-red,#ef4444))}
.mc-ln{padding:0 8px;text-align:right;color:var(--ui-text-quaternary);user-select:none}
.mc-diff-sign{text-align:center;user-select:none}
.mc-diff-text{white-space:pre;padding-right:16px}
.mc-files{display:grid;grid-template-columns:260px minmax(0,1fr);gap:12px;align-items:start}
.mc-tree{overflow:hidden}
.mc-tree-head{padding:8px;border-bottom:1px solid color-mix(in srgb,var(--ui-stroke-secondary) 35%,transparent)}
.mc-tree-list{max-height:calc(100vh - 260px);overflow:auto;padding:4px}
.mc-tree-row{display:flex;align-items:center;gap:5px;width:100%;padding:3px 8px;border:0;border-radius:5px;font:inherit;font-size:12px;text-align:left;cursor:pointer;background:transparent;color:var(--ui-text-secondary);white-space:nowrap}
.mc-tree-row:hover{background:var(--chrome-action-hover);color:var(--ui-text-primary)}
.mc-tree-row[data-on]{background:color-mix(in srgb,var(--ui-accent) 12%,transparent);color:var(--ui-text-primary)}
.mc-file-wrap{min-width:0;overflow:hidden}
.mc-file-head{display:flex;align-items:center;gap:8px;padding:8px 12px;border-bottom:1px solid color-mix(in srgb,var(--ui-stroke-secondary) 35%,transparent)}
.mc-code{padding:0 4px;overflow:auto;max-height:calc(100vh - 260px)}
.mc-code .mc-md,.mc-code pre{margin:0}
.mc-code-plain{border-radius:0;max-height:calc(100vh - 260px);overflow:auto}
.mc-skills-grid{display:grid;grid-template-columns:minmax(0,1fr) 380px;gap:16px;align-items:start}
.mc-library{overflow:hidden}
.mc-library-head{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-bottom:1px solid color-mix(in srgb,var(--ui-stroke-secondary) 35%,transparent)}
.mc-library-list{max-height:calc(100vh - 300px);overflow-y:auto;padding:4px 6px}
.mc-lib-row{display:flex;align-items:flex-start;gap:8px;padding:7px 8px;border-radius:8px;cursor:grab;user-select:none}
.mc-lib-row:hover{background:var(--chrome-action-hover)}
.mc-lib-row[data-on]{background:color-mix(in srgb,var(--ui-accent) 11%,transparent);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ui-accent) 40%,transparent)}
.mc-lib-row:active{cursor:grabbing}
.mc-grip{margin-top:2px;color:var(--ui-text-quaternary)}
.mc-src{flex-shrink:0;font-size:10px;padding:1px 6px;border-radius:4px;background:var(--ui-bg-quaternary);color:var(--ui-text-tertiary)}
.mc-src[data-src^=Grok]{color:color-mix(in srgb,var(--ui-purple,#a855f7) 80%,var(--ui-text-primary))}
.mc-src[data-src="Hermes library"]{color:var(--ui-accent)}
.mc-dropcol{position:sticky;top:56px;display:flex;flex-direction:column;gap:10px;max-height:calc(100vh - 80px);overflow-y:auto;padding:2px}
.mc-drop-hint{padding:0 2px}
.mc-drop{display:flex;flex-direction:column;gap:9px;padding:12px;transition:box-shadow .12s,background .12s}
.mc-drop[data-hover]{background:color-mix(in srgb,var(--ui-accent) 8%,var(--ui-bg-card,transparent));box-shadow:inset 0 0 0 2px var(--ui-accent)}
.mc-drop-head{display:flex;align-items:center;gap:10px}
.mc-skill-chip{display:inline-flex;align-items:center;gap:4px;height:22px;padding:0 4px 0 8px;border-radius:6px;font-size:11px;font-family:var(--font-mono,ui-monospace,monospace);background:color-mix(in srgb,var(--ui-accent) 11%,transparent);color:var(--ui-text-primary)}
.mc-skill-chip button{display:inline-grid;place-items:center;width:16px;height:16px;border:0;border-radius:4px;background:transparent;color:var(--ui-text-tertiary);cursor:pointer}
.mc-skill-chip button:hover{background:var(--chrome-action-hover);color:var(--ui-text-primary)}
.mc-col-side{display:flex;flex-direction:column;gap:0}
.mc-servers{padding:4px 6px 6px;margin-bottom:18px}
.mc-servers-head{display:flex;align-items:center;gap:7px;padding:8px 8px 4px;font-size:12px;font-weight:600}
.mc-servers-head .codicon{color:var(--ui-accent)}
.mc-server{display:flex;align-items:center;gap:10px;padding:7px 8px;border-radius:9px}
.mc-server-name{display:flex;align-items:center;gap:6px;font-size:12.5px;font-weight:500}
.mc-dot[data-tone=bad]{background:var(--ui-red,#ef4444)}
.mc-chats{margin-bottom:22px}
.mc-chat-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:10px}
.mc-chat-card{display:flex;flex-direction:column;gap:7px;padding:12px 14px;border:0;font:inherit;text-align:left;color:inherit;cursor:pointer;transition:transform .15s,box-shadow .15s}
.mc-chat-card:hover{transform:translateY(-1px)}
.mc-chat-card[data-busy]{box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ui-accent) 45%,transparent)}
.mc-chat-card-top{display:flex;align-items:center;gap:8px}
.mc-chat-card-name{font-size:13px;font-weight:600}
.mc-chat-card-last{font-size:11.5px;line-height:1.4;color:var(--ui-text-tertiary);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.mc-chat-empty{display:flex;align-items:center;gap:10px;width:100%;padding:14px 16px;border:0;font:inherit;font-size:12.5px;text-align:left;color:var(--ui-text-secondary);cursor:pointer;background:transparent;outline:1px dashed color-mix(in srgb,var(--ui-stroke-secondary) 70%,transparent);outline-offset:-1px}
.mc-chat-empty .codicon{color:var(--ui-accent)}
.mc-onboard-manager{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.mc-chat{padding-top:4px}
.mc-chat-header{display:flex;align-items:center;gap:12px;margin:2px 0 14px}
.mc-chat-title{display:inline-flex;align-items:center;gap:8px;border:0;background:none;padding:0;font:inherit;font-size:18px;font-weight:600;letter-spacing:-.01em;color:var(--ui-text-primary);cursor:text}
.mc-chat-title .codicon{opacity:0;color:var(--ui-text-tertiary)}
.mc-chat-title:hover .codicon{opacity:1}

.mc-chat .mc-chat-grid{display:grid;grid-template-columns:minmax(0,1fr) 400px;gap:16px;align-items:start}
.mc-chat-main{display:flex;flex-direction:column;height:calc(100vh - 210px);min-height:460px;overflow:hidden}
.mc-convo{flex:1;overflow-y:auto;padding:16px;display:flex;flex-direction:column;gap:12px}
.mc-convo-event{display:flex;align-items:center;gap:6px;align-self:center;padding:3px 10px;border-radius:999px;font-size:11px;color:var(--ui-text-tertiary);background:var(--ui-bg-quaternary)}
.mc-convo-event[data-error]{color:var(--ui-red,#ef4444)}
.mc-toolrow{margin-left:34px;font-size:11.5px;color:var(--ui-text-tertiary)}
.mc-toolrow>summary{display:flex;align-items:center;gap:6px;cursor:pointer;list-style:none;min-width:0}
.mc-toolrow>summary .mc-mono{min-width:0}
.mc-toolrow[data-error]>summary{color:var(--ui-red,#ef4444)}
.mc-toolrow .mc-pre{margin-top:6px;max-height:220px;overflow:auto}
.mc-chat-side{display:flex;flex-direction:column;height:calc(100vh - 210px);min-height:460px;overflow:hidden;position:sticky;top:56px}
.mc-chat-tabs{display:flex;flex-wrap:wrap;gap:5px;padding:10px 12px;border-bottom:1px solid color-mix(in srgb,var(--ui-stroke-secondary) 35%,transparent)}
.mc-chat-tabs .mc-chip{padding-left:4px}
.mc-chat-tabs .mc-chip-ghost{padding-left:8px}
.mc-chat-side-body{flex:1;overflow-y:auto;padding:12px 14px;display:flex;flex-direction:column;gap:12px}
.mc-chat-mobile-tabs{display:none !important}
.mc-wtab{display:flex;flex-direction:column;gap:10px}
.mc-wtab-head{display:flex;align-items:center;gap:10px}
.mc-wcard{display:flex;flex-direction:column;gap:6px;padding:10px 12px;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ui-stroke-secondary) 42%,transparent),inset 3px 0 0 0 var(--mc-node,transparent)}
.mc-wcard[data-tone=live]{--mc-node:var(--ui-accent)}
.mc-wcard[data-tone=good]{--mc-node:var(--ui-green,#22c55e)}
.mc-wcard[data-tone=warn]{--mc-node:var(--ui-yellow,#eab308)}
.mc-wcard-title{font-size:12.5px;font-weight:600;min-width:0}
.mc-wcard .mc-md{font-size:12px}
@media (max-width:1100px){.mc-chat .mc-chat-grid{grid-template-columns:minmax(0,1fr)}.mc-chat-mobile-tabs{display:inline-grid !important;margin-bottom:10px}.mc-chat [data-mobile-hidden]{display:none}.mc-chat-side{position:static}}
.mc-crumb{display:inline-flex;align-items:center;gap:4px;font-size:13px;font-weight:600;color:var(--ui-text-secondary);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mc-projects-hero{display:flex;align-items:flex-end;justify-content:space-between;gap:16px;flex-wrap:wrap;margin:30px 0 26px}
.mc-project-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:12px}
.mc-project{display:flex;flex-direction:column;gap:10px;padding:14px 16px;border:0;font:inherit;text-align:left;color:inherit;cursor:pointer;transition:transform .15s,box-shadow .15s}
.mc-project:hover{transform:translateY(-1px);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ui-stroke-secondary) 75%,transparent),0 10px 28px -18px rgba(0,0,0,.35)}
.mc-project[data-busy]{box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ui-accent) 45%,transparent)}
.mc-project-top{display:flex;align-items:center;gap:10px}
.mc-project-icon{display:grid;place-items:center;width:32px;height:32px;flex-shrink:0;border-radius:9px;color:var(--ui-accent);background:color-mix(in srgb,var(--ui-accent) 12%,transparent)}
.mc-project-icon[data-mode=coding]{color:color-mix(in srgb,var(--ui-purple,#a855f7) 85%,var(--ui-text-primary));background:color-mix(in srgb,var(--ui-purple,#a855f7) 13%,transparent)}
.mc-project-name{font-size:14px;font-weight:600}
.mc-project-last{font-size:12px;line-height:1.45;color:var(--ui-text-tertiary);min-height:34px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.mc-project-foot{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.mc-tag[data-k=open]{color:var(--ui-accent)}
@media (max-width:1100px){.mc-code-grid,.mc-skills-grid,.mc-files{grid-template-columns:minmax(0,1fr)}.mc-branches,.mc-dropcol{position:static;max-height:none}}
@media (max-width:1100px){.mc-columns,.mc-detail-grid{grid-template-columns:minmax(0,1fr)}.mc-detail-side{position:static}.mc-thread{height:560px}}
@media (max-width:760px){.mc-topbar{flex-wrap:wrap;row-gap:6px}.mc-section-head{flex-wrap:wrap;row-gap:6px}.mc-commit .mc-faint{display:none}.mc-topbar>.mc-grow{flex-basis:0}.mc-nav{order:9;max-width:100%;overflow-x:auto}.mc-ws-trigger{max-width:200px}.mc-pipe-arrow>span{display:none}.mc-pipe-arrow .codicon{position:static;transform:rotate(90deg)}.mc-composer{padding:12px 12px 10px 14px}.mc-team-goal{font-size:17px}.mc-code-top .mc-key{display:none}.mc-pr{flex-wrap:wrap;justify-content:flex-end}.mc-pr-reason{text-align:left;max-width:none}.mc-branch-head .mc-row{flex-wrap:wrap}.mc-skills-grid{gap:12px}.mc-library-list{max-height:420px}.mc-mode-cards{grid-template-columns:1fr}.mc-form-row{flex-wrap:wrap}.mc-composer-foot{flex-wrap:wrap}.mc-wrap{padding:8px 16px 48px}.mc-topbar{margin:0 -16px;padding:6px 16px}.mc-stats{grid-template-columns:repeat(2,minmax(0,1fr))}.mc-pipe{grid-template-columns:minmax(0,1fr)}.mc-pipe-arrow{height:18px}.mc-greet{font-size:24px}.mc-hero{margin-top:24px}}
`

function injectStyles() {
  const el = document.createElement('style')
  el.id = 'mission-control-styles'
  el.textContent = CSS
  document.head.appendChild(el)

  return () => el.remove()
}

// ── Artifacts: everything produced, newest first, grouped by the project it came from ──

const ARTIFACTS_PATH = '/library'
const ART_ICON = { studio: 'play-circle', slides: 'preview', doc: 'file-text', sheet: 'table', form: 'checklist', drive: 'cloud', github: 'github', link: 'link', file: 'file', image: 'file-media' }
const ART_KINDS = [
  { id: 'all', label: 'All' },
  { id: 'studio', label: 'Study', match: ['studio'] },
  { id: 'slides', label: 'Slides', match: ['slides'] },
  { id: 'doc', label: 'Docs', match: ['doc'] },
  { id: 'sheet', label: 'Sheets', match: ['sheet', 'form'] },
  { id: 'file', label: 'Files', match: ['file', 'image'] },
  { id: 'link', label: 'Links', match: ['link', 'github', 'drive'] }
]

function artifactHref(a) {
  return a.url || (a.upload_id ? `/api/plugins/${ID}/uploads/${a.upload_id}` : `/api/plugins/${ID}/artifacts/file?path=${encodeURIComponent(a.path)}`)
}

function openSource(src) {
  if (src.type === 'project-chat' || src.type === 'card') {
    openProject(src.project, 'chat')
    host.navigate(PATH)
  } else if (src.type === 'conversation') {
    try {
      window.sessionStorage.setItem('hermes-chat-open', src.conv_id)
    } catch {
      // private mode: Chat just opens on its last conversation
    }

    host.navigate('/chat')
  } else if (src.type === 'session') {
    host.navigate(`/${src.session_id}`)
  }
}

function sourceLabel(src) {
  if (src.type === 'card') {
    return `${src.worker} · ${src.title}`
  }

  return src.title
}

function ArtifactRow({ a, showGroup }) {
  const title = a.title || (a.url ? `${trType(a.type_label)} · ${a.url.replace(/^https?:\/\//, '').slice(0, 48)}` : a.path.split('/').pop())

  return h(
    'div',
    { className: 'mc-art-row', 'data-broken': a.broken || a.trashed || undefined },
    a.kind === 'image' && a.upload_id
      ? h('img', { alt: '', className: 'mc-art-thumb', loading: 'lazy', src: artifactHref(a) })
      : h('span', { className: 'mc-art-icon', 'data-kind': a.kind }, h(Codicon, { name: ART_ICON[a.kind] || 'file', size: '0.95rem' })),
    h(
      'div',
      { className: 'mc-grow mc-minw0' },
      h('a', { className: 'mc-art-title', href: artifactHref(a), rel: 'noreferrer', target: a.kind === 'studio' ? undefined : '_blank' }, title),
      h(
        'div',
        { className: 'mc-art-meta' },
        h('span', null, trType(a.type_label)),
        h('span', null, ago(a.ts)),
        showGroup ? h('span', null, groupName(a.group)) : null,
        a.broken ? h('span', { className: 'mc-error-text' }, tr('link does not open')) : null,
        a.trashed ? h('span', { className: 'mc-error-text' }, tr('in Drive trash')) : null,
        a.mentions > 1 ? h('span', null, tr('mentioned {0}×', a.mentions)) : null
      ),
      h(
        'div',
        { className: 'mc-art-sources' },
        a.sources.slice(0, 3).map(src =>
          h('button', { className: 'mc-chip mc-chip-ghost mc-chip-xs', key: src.key, onClick: () => openSource(src), title: tr('Open the conversation this came from'), type: 'button' }, h(Codicon, { name: src.type === 'card' ? 'person' : 'comment-discussion', size: '0.65rem' }), h('span', { className: 'mc-ellipsis' }, sourceLabel(src)))
        )
      )
    ),
    h(CopyButton, { buttonSize: 'xs', buttonVariant: 'ghost', label: tr('Copy link'), text: a.url || a.path }),
    h('a', { className: 'mc-art-open', href: artifactHref(a), rel: 'noreferrer', target: a.kind === 'studio' ? undefined : '_blank' }, h(Codicon, { name: a.kind === 'studio' ? 'play' : 'link-external', size: '0.8rem' }), tr('Open'))
  )
}

function ArtifactsPage() {
  const [mode, setMode] = useState(() => storage?.get('art-mode', 'project') || 'project')
  const [kind, setKind] = useState('all')
  const [search, setSearch] = useState('')
  const [collapsed, setCollapsed] = useState({})
  const { data, error, isLoading, refetch, isFetching } = useQuery({
    queryKey: [...KEY, 'artifacts'],
    queryFn: () => api('/artifacts'),
    refetchInterval: 30_000
  })

  // Titles of new Google files are looked up in the background; refresh once they land.
  useEffect(() => {
    if (data?.items?.some(a => a.url && ['slides', 'doc', 'sheet', 'form'].includes(a.kind) && !a.title && !a.broken)) {
      const t = setTimeout(() => void refetch(), 4_000)

      return () => clearTimeout(t)
    }
  }, [data, refetch])

  const items = useMemo(() => {
    const k = ART_KINDS.find(x => x.id === kind)
    const needle = search.trim().toLowerCase()

    return (data?.items || []).filter(a => (!k?.match || k.match.includes(a.kind)) && (!needle || `${a.title} ${a.url || a.path} ${a.group.name} ${a.sources.map(sourceLabel).join(' ')}`.toLowerCase().includes(needle)))
  }, [data, kind, search])

  const groups = useMemo(() => {
    const out = []
    const byId = {}

    for (const a of items) {
      if (!byId[a.group.id]) {
        byId[a.group.id] = { ...a.group, items: [] }
        out.push(byId[a.group.id])
      }

      byId[a.group.id].items.push(a)
    }

    return out
  }, [items])

  const changeMode = m => {
    setMode(m)
    storage?.set('art-mode', m)
  }

  let body

  if (error) {
    body = h(ErrorState, { title: tr('Could not load artifacts'), description: errText(error) })
  } else if (isLoading) {
    body = h(Skeleton, { style: { height: 240 } })
  } else if (!items.length) {
    body = h(Empty, { icon: 'files', title: search || kind !== 'all' ? tr('Nothing matches') : tr('No artifacts yet') }, tr('Slides, Docs, files and links your projects, workers and chats produce show up here.'))
  } else if (mode === 'recent') {
    body = h('div', { className: 'mc-card mc-art-list' }, items.map(a => h(ArtifactRow, { a, key: `${a.group.id}|${a.url || a.path}`, showGroup: true })))
  } else {
    body = groups.map(g =>
      h(
        'section',
        { className: 'mc-art-group', key: g.id },
        h(
          'div',
          { className: 'mc-art-group-head' },
          h('button', { className: 'mc-art-toggle', onClick: () => setCollapsed(c => ({ ...c, [g.id]: !c[g.id] })), type: 'button' }, h(Codicon, { name: collapsed[g.id] ? 'chevron-right' : 'chevron-down', size: '0.8rem' }), h(Codicon, { name: g.type === 'project' ? 'folder-library' : g.type === 'chat' ? 'comment-discussion' : 'history', size: '0.85rem' }), h('b', null, groupName(g))),
          h('span', { className: 'mc-faint' }, tr('{0} · updated {1}', g.items.length, ago(g.items[0].ts))),
          h('span', { className: 'mc-grow' }),
          g.type === 'project' ? h(Button, { onClick: () => openSource({ type: 'project-chat', project: g.slug }), size: 'xs', variant: 'ghost' }, tr('Open project')) : null
        ),
        collapsed[g.id] ? null : h('div', { className: 'mc-card mc-art-list' }, g.items.map(a => h(ArtifactRow, { a, key: a.url || a.path })))
      )
    )
  }

  return h(
    'div',
    { className: 'mc-page' },
    h(
      'div',
      { className: 'mc-wrap' },
      h(
        'div',
        { className: 'mc-art-top' },
        h('h1', { className: 'mc-art-h1' }, tr('Artifacts')),
        h('span', { className: 'mc-faint' }, data ? tr('{0} items', data.items.length) : ''),
        isFetching ? h(GlyphSpinner, { ariaLabel: tr('refreshing') }) : null,
        h('span', { className: 'mc-grow' }),
        h(SegmentedControl, {
          onChange: changeMode,
          options: [
            { id: 'project', label: tr('By project') },
            { id: 'recent', label: tr('Recent') }
          ],
          sizing: 'content',
          value: mode
        })
      ),
      h(
        'div',
        { className: 'mc-art-filters' },
        ART_KINDS.map(k => h('button', { className: 'mc-chip mc-chip-xs', 'data-on': kind === k.id, key: k.id, onClick: () => setKind(k.id), type: 'button' }, tr(k.label))),
        h('span', { className: 'mc-grow' }),
        h(SearchField, { onChange: setSearch, placeholder: tr('Search artifacts…'), value: search, variant: 'box' })
      ),
      body
    )
  )
}

// ── registration ─────────────────────────────────────────────────────────────

async function maybeLand() {
  // Open on Mission Control when the app boots into an empty new chat — never yank someone who
  // is already somewhere else or has started typing.
  if (storage?.get('landing', true) === false) {
    return
  }

  const hash = window.location.hash.replace(/^#/, '')

  if ((hash && hash !== '/') || performance.now() > 20_000 || host.state.activeSessionId.get()) {
    return
  }

  try {
    const draft = await host.composer.getDraft(null)

    if (draft && draft.trim()) {
      return
    }
  } catch {
    // no composer yet: nothing typed
  }

  const now = window.location.hash.replace(/^#/, '')

  if (!now || now === '/') {
    host.navigate(PATH)
  }
}

const LocalizedPage = localized(MissionControlPage)
const LocalizedArtifactsPage = localized(ArtifactsPage)
const LocalizedStatusChip = localized(StatusChip)

export default {
  id: ID,
  name: 'Projects',
  register(ctx) {
    const DEEP_PATHS = [PATH, ARTIFACTS_PATH]
    // A cold load of a deep link can lose a race: until this route registers, the app reads the
    // path as a session id and falls back to "/". Put the deep link back once.
    for (const deep of DEEP_PATHS) {
      if (window.location.hash !== `#${deep}`) {
        continue
      }

      const started = Date.now()
      const watch = setInterval(() => {
        const hash = window.location.hash

        if (hash === '#/' || hash === '') {
          host.navigate(deep)
          clearInterval(watch)
        } else if (hash !== `#${deep}` || Date.now() - started > 15_000) {
          clearInterval(watch)
        }
      }, 200)

      ctx.onDispose(() => clearInterval(watch))
    }
    rest = ctx.rest
    storage = ctx.storage
    $board.set(ctx.storage.get('board', '') || '')
    $view.set(ctx.storage.get('view', 'projects') || 'projects')
    $project.set(ctx.storage.get('project', null) || null)
    $draft.set(ctx.storage.get('draft', '') || '')
    ctx.onDispose(injectStyles())
    ctx.onDispose(() => {
      rest = null
      storage = null
    })

    ctx.i18n?.register?.({ en: { loc: 'en' }, zh: { loc: 'zh' }, 'zh-hant': { loc: 'zh' } })

    const syncLocale = () => {
      LOCALE = ctx.i18n?.t?.('loc') || LOCALE
    }

    syncLocale()

    ctx.registerMany([
      { id: 'page', area: ROUTES_AREA, data: { path: PATH }, render: () => h(LocalizedPage, null) },
      { id: 'legacy-page', area: ROUTES_AREA, data: { path: LEGACY_PATH }, render: () => h(LocalizedPage, { legacy: true }) },
      { id: 'artifacts-page', area: ROUTES_AREA, data: { path: ARTIFACTS_PATH }, render: () => h(LocalizedArtifactsPage, null) },
      { id: 'nav-first', area: SIDEBAR_NAV_PREFS_AREA, order: 10, data: { order: [`${ID}:nav`] } },
      { id: 'chip', area: STATUSBAR_AREAS.right, order: 79, render: () => h(LocalizedStatusChip, null) }
    ])

    // Sidebar rows and palette commands take plain strings read at registration, so they are
    // re-registered (same ids) whenever the app language changes.
    const registerLabels = () => {
      syncLocale()

      return ctx.registerMany([
        { id: 'nav', area: SIDEBAR_NAV_AREA, order: 1, data: { codicon: 'folder-library', label: tr('Projects'), path: PATH } },
        { id: 'artifacts', area: SIDEBAR_NAV_AREA, order: 4, data: { codicon: 'files', label: tr('Artifacts'), path: ARTIFACTS_PATH } },
        {
          id: 'open',
          area: PALETTE_AREA,
          data: {
            id: 'mission-control.open',
            keywords: ['projects', 'mission', 'control', 'home', 'teams', 'manager', 'workers'],
            label: tr('Open Projects'),
            run: () => host.navigate(PATH)
          }
        },
        {
          id: 'workers',
          area: PALETTE_AREA,
          data: {
            id: 'mission-control.workers',
            keywords: ['onboard', 'worker', 'profile', 'skills'],
            label: tr('Projects: Workers'),
            run: () => {
              $teamId.set(null)
              $project.set(null)
              $view.set('workers')
              host.navigate(PATH)
            }
          }
        },
        {
          id: 'landing',
          area: PALETTE_AREA,
          data: {
            id: 'mission-control.toggleLanding',
            keywords: ['mission', 'control', 'landing', 'home', 'startup'],
            label: tr('Projects: Toggle opening on launch'),
            run: () => {
              const next = ctx.storage.get('landing', true) === false

              ctx.storage.set('landing', next)
              host.notify({ kind: 'info', message: next ? tr('The Webapp now opens on Projects.') : tr('The Webapp now opens on a new chat.') })
            }
          }
        }
      ])
    }

    let disposeLabels = registerLabels()

    ctx.i18n?.onLocaleChange?.(() => {
      disposeLabels()
      disposeLabels = registerLabels()
    })

    void maybeLand()
  }
}
