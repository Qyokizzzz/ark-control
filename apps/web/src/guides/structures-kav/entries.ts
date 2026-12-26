import manual from './manual.md?raw';
export const kavPath = '/guides/structures-kav';
export const workshop = 'https://steamcommunity.com/sharedfiles/filedetails/?id=3461528683';
export const changes = 'https://steamcommunity.com/sharedfiles/filedetails/changelog/3461528683';
const wiki = 'https://ark.wiki.gg/wiki/Mod%3AStructures_Plus';
const plus = (name: string) => wiki + '/S%2B_' + name;
export const sources = {
  workshop: ['Kav 创意工坊', workshop],
  changes: ['Kav 更新记录', changes],
  pull: ['S+ 资源拉取', wiki],
  station: ['S+ 制作台', plus('Crafting_Station')],
  multi: ['S+ 多功能枪', plus('Multi-Tool')],
  omni: ['S+ 万能遥控器', plus('Omni_Tool')],
  controls: [
    '工具按键图解',
    'https://www.miark.online/news/18302-friday-feature-omni-tool-and-multi-tool',
  ],
  storage: ['S+ 专用存储', plus('Dedicated_Storage')],
  intake: ['S+ 存储入口', plus('Dedicated_Storage_Intake')],
  tcu: ['S+ 转移控制器', plus('Transfer_Control_Unit')],
  aggregator: ['S+ 聚合器', plus('Item_Aggregator')],
  collector: ['S+ 收集器', plus('Item_Collector')],
  hatchery: ['S+ 孵化器', plus('Hatchery')],
  nanny: ['S+ 保姆', 'https://ark.wiki.gg/wiki/Mod%3AS%2B_Nanny'],
  vivarium: ['S+ 生态箱', plus('Vivarium')],
  mutator: ['S+ 突变器', plus('Mutator')],
  propagator: ['S+ 繁殖器', plus('Propagator')],
  scanner: ['S+ 泰克传送器', plus('Tek_Transmitter')],
} as const;

export const categories = {
  start: '入门与制作',
  build: '建筑与工具',
  transfer: '搬运与仓储',
  farm: '自动化生产',
  breed: '孵化与繁育',
  tek: '泰克与寻龙',
  devices: '物品与机制详解',
  parts: '建筑部件对照',
} as const;
export type Category = keyof typeof categories;
export interface Entry {
  id: string;
  category: Category;
  title: string;
  name: string;
  keywords: string;
  answer: string;
  steps: string[];
  tip?: string;
  refs: (keyof typeof sources)[];
}

const questions: Entry[] = [
  {
    id: 'start',
    category: 'start',
    title: '第一次用 Kav，先做什么？',
    name: 'Crafting Station',
    keywords: '新手 入门 工作台 怎么做 学习 印痕 S+制作台 制造台 哪里制作 解锁',
    answer: '先找模组制作台，再用一件便宜的配方练习拉取。学会这两步，就可以从基地各处调材料。',
    steps: [
      '打开印痕，分别搜索 Kav、S+ 或 Crafting Station。先看图标和制作说明，区分原版、其他建筑模组和 Kav 的同名物品。',
      '学习后在人物制作栏找制作台。制作并放在储物箱附近，打开台子，切到制作页。',
      '选一件已经学过的物品，设为 1 份，拉取材料。看到材料进入制作台后，再点击制作。',
    ],
    tip: '找不到印痕时，先清空搜索和分类，检查等级、前置印痕和服务器禁用项。并非每张地图都开放全部建筑。',
    refs: ['workshop', 'station', 'pull'],
  },
  {
    id: 'pull',
    category: 'start',
    title: '怎么一键拉齐制作材料？',
    name: 'Pull Resources · Craft',
    keywords:
      '一键拉取 拉取资源 拉材料 拉东西 拉资源 吸材料 拉物资 拉取材料 批量制作 缺材料 配方 图纸 蓝图 pull crafting',
    answer: '先打开要制作物品的那个背包，在制作页选配方，再填制作份数。材料会进入当前容器。',
    steps: [
      '例如要做 5 个相同部件，打开对应工作台，选中印痕或蓝图，确认配方能在这里制作。',
      '把拉取数量改为 5，再点配方拉取按钮。这个数字是制作次数，单次产出多件时要先换算。',
      '对照配方看还缺哪一项。材料齐后单独开始制作，需要燃料或供电的设备仍要启动。',
    ],
    tip: '拉取只负责搬材料。找不到某项资源时，用单项拉取查看系统能识别哪些来源。',
    refs: ['pull', 'changes'],
  },
  {
    id: 'grab',
    category: 'start',
    title: '只想拿一批金属，怎么指定来源？',
    name: 'Grab · Pull',
    keywords: '手动拉取 指定数量 单独拉取 拉铁 拿材料 取物品 来源 云朵 资源列表',
    answer: '使用资源列表按物品拉取，不必先凑一套配方。',
    steps: [
      '先打开接收端。例如把金属搬进熔炉，就从熔炉物品栏操作。',
      '打开拉取资源列表。按钮为灰色时先选中物品或印痕，再选金属，查看附近来源和可用数量。',
      '勾选需要取用的来源，输入数量并确认。检查接收端是否增加，避免再次扣走其他箱子的库存。',
    ],
    refs: ['pull'],
  },
  {
    id: 'repair',
    category: 'start',
    title: '装备坏了，怎么快速修理？',
    name: 'Repair',
    keywords: '修理装备 修复 维修 修枪 护甲 武器 耐久 修东西',
    answer: '选中损坏的实物，用修理拉取补齐材料，再执行修理。',
    steps: [
      '查看物品说明。如果需要铁匠台等设施，先把损坏的装备放进去。',
      '选中装备本身，使用修理材料按钮，检查缺料提示。',
      '材料到齐后点击修理。若选中的是制作蓝图，界面会按新做一件计算。',
    ],
    tip: '修建筑用 Multi-Tool 的 Repair 模式，操作对象不同。',
    refs: ['pull', 'multi'],
  },
  {
    id: 'pull-help',
    category: 'start',
    title: '没有拉取按钮，或明明有材料却拉不到？',
    name: 'Pull Options',
    keywords:
      '无法拉取 拉取图标 拉不到材料 无法拉取材料 拉取失败 拉不到 拉不动 拉取不出来 拉取按钮消失 没有拉取 拉取没反应 拉不了 缺少资源 灰色 无反应 重启',
    answer: '按钮消失和来源列表为空是两个问题。先用身边的普通箱子和少量石头做一次测试。',
    steps: [
      '没有按钮时，重新打开背包，再换到人物背包和模组制作台对比。请确认客户端与服务器使用同一版本。',
      '能看到按钮时，把少量石头放入有权限的近处箱子，关闭箱子，让队友也退出。打开接收端，查看能否单独拉到石头。',
      '测试成功就检查原来源的距离、访问权限、是否正被使用及物品种类。测试失败则检查接收端空位，稍等再试，别连续点。',
    ],
    tip: 'Kav 作者修复过重启后拉取入口不显示的问题，也加入了拉取频率限制。仍异常时把地图、容器名称和截图发给管理员。',
    refs: ['changes', 'pull'],
  },
  {
    id: 'tools',
    category: 'build',
    title: '多功能枪和万能遥控器有什么区别？怎么切模式？',
    name: 'Multi-Tool · Omni Tool',
    keywords:
      '多功能工具 多功能枪 万用枪 多用枪 工具枪 万能工具 全能工具 万能遥控器 切换模式 轮盘 快捷键 按键 R键 换弹 左键 右键',
    answer:
      '手枪样的 Multi-Tool 管建筑和生物，遥控器样的 Omni Tool 管背包和转移。PC 默认用 R 打开模式轮盘。',
    steps: [
      '把工具拖到快捷栏并拿在手上。按住换弹键（默认 R），把鼠标移到目标模式，松开按键后看屏幕上的模式名。',
      'Multi-Tool 部分模式可用右键切换子功能。检查屏幕提示后再执行，尤其要分清回收和拆毁。',
      'Omni Tool 的右键因模式而异。例如基础转移用它选来源，专用存储模式会处理自己的背包。',
    ],
    tip: '改过键位就找“换弹”和“拖拽尸体”的绑定。Kav 对两种工具都加过限制，以当前工具提示为准。',
    refs: ['controls', 'multi', 'omni', 'changes'],
  },
  {
    id: 'pickup',
    category: 'build',
    title: '建筑放错了，怎样收回背包？',
    name: 'Structure · Pick Up',
    keywords:
      '回收建筑 收回建筑 捡起建筑 拾取建筑 捡起 拆除 拆房子 捡建筑 回收枪 拆迁枪 拆毁 demolish pickup 收建筑 收起 移动建筑',
    answer: '用多功能枪的 Structure 模式，确认子模式显示 Pick Up。Demolish 会拆毁目标。',
    steps: [
      '先把容器物品转走，检查目标上方或相邻建筑是否依靠它支撑。承重件最后处理。',
      '装备 Multi-Tool，进 Structure。根据提示切到 Pick Up，瞄准目标并再次核对名称。',
      '先试一个独立部件，确认物品回到背包后再继续。若无拾取选项，先查部落权限和可回收限制。',
    ],
    tip: '没有 Pick Up 时不要用 Demolish 代替。拆毁后可能只返还部分材料。',
    refs: ['multi', 'controls'],
  },
  {
    id: 'glass',
    category: 'build',
    title: '玻璃怎么调透明度？能复制整排外观吗？',
    name: 'Glass · Model',
    keywords: '玻璃墙 透明玻璃 单向玻璃 透明度 外观 模型 变形 换皮 复制设置 窗户',
    answer: 'Glass 调透光效果，Model 选建筑外观。先调好一块样板，再复制给同类建筑。',
    steps: [
      '装备多功能枪。切到 Glass 处理玻璃透明度，或选 Model 调整支持变体的建筑。',
      '做完一块后从墙内外分别检查效果，尤其留意放置方向。',
      '在支持复制的模式中，右键读取样板，左键把设置应用到另一块。先确认第二块效果再批量处理。',
    ],
    refs: ['multi', 'controls'],
  },
  {
    id: 'visibility',
    category: 'build',
    title: '水管、电线消失了，如何找回来？',
    name: 'Visibility · Remote · Repair',
    keywords: '隐藏 显示 管道 看不见 电缆 围栏地基 水线 开门 关门 开关 修建筑 远程控制',
    answer: '先用 Visibility 检查是否被隐藏。切换可见性只改变显示效果，不会为设备接电或通水。',
    steps: [
      '拿出 Multi-Tool，选 Visibility，在已知管线经过的位置按工具提示切换显示。',
      '如果管线已经可见，沿线检查断点、水源或供电。设备只是没启动时可切到 Remote 选择开、关或门控。',
      '受损的建筑用 Repair 模式瞄准修理，先准备所需材料。',
    ],
    refs: ['multi'],
  },
  {
    id: 'dino-mode',
    category: 'build',
    title: '怎么给一只龙切换跟随、巡逻或交配？',
    name: 'Dino Mode',
    keywords:
      '恐龙模式 自动交配 停止交配 口哨 忽略哨声 跟随 游荡 绝育 认领 kill spay chibify mating wandering',
    answer: 'Multi-Tool 的 Dino 模式可以针对单只生物切换行为。先看子模式，再看准星指向的名字。',
    steps: [
      '进 Dino 模式，按提示切到 Toggle Follow（跟随）、Toggle Wandering（游荡）或 Toggle Mating（交配）。',
      '让目标离开拥挤的龙群，确认名称后再操作一次。打开生物行为轮盘验证当前状态。',
      '若不响应群体口哨，检查是否启用了忽略口哨。',
    ],
    tip: 'Kill、Spay 和 Chibify 涉及处死、绝育或转成迷你宠物。不要在种龙上试这些选项。',
    refs: ['multi', 'controls'],
  },
  {
    id: 'basic',
    category: 'transfer',
    title: '怎么把采集龙的背包搬到箱子里？',
    name: 'Basic Transfer',
    keywords: '一键转移 一键搬运 搬家 转移枪 龙包 背包搬运 传送物品 基础转移 传物品 搬东西 G键',
    answer: '万能遥控器切到 Basic Transfer，右键选来源，左键选接收端。这个模式适合整包搬运。',
    steps: [
      '先清点龙包，取出不想搬走的食物、装备或贵重品。只想搬一种材料时改用高级转移。',
      '右键对准采集龙，确认工具记录的来源名称，再左键对准目标箱。检查两边余量。',
      '想把自己设为一端时，用拖拽键（默认 G）指定自己，配合右键作为来源或左键作为目标。',
    ],
    tip: '用一组石头试方向。目标满了或没有访问权限时，先检查源背包里还剩多少。',
    refs: ['controls', 'omni'],
  },
  {
    id: 'advanced',
    category: 'transfer',
    title: '只搬矿石、不搬肉，怎么保存转移方案？',
    name: 'Advanced Transfer',
    keywords: '高级转移 物品过滤 白名单 筛选 预设 批量搬运 分拣 preset 多个箱子',
    answer:
      '在 Advanced Transfer 中分别指定来源、物品和目的地。将这三个条件保存成预设，下次可以重复使用。',
    steps: [
      '例如把甲龙背包里的金属送进熔炉，先给目标熔炉命名，避免选到另一排设备。',
      '打开高级转移，把甲龙选为来源，只勾选金属，在目标栏按名称筛选出需要的熔炉。',
      '先用少量矿石执行一次，确认龙包里的其他物品没变。保存并命名预设，例如“甲龙 → 东区熔炉”。',
    ],
    tip: '换基地后重新检查源和目标。预设可能匹配到附近另一个同名容器。',
    refs: ['omni', 'controls'],
  },
  {
    id: 'tcu',
    category: 'transfer',
    title: '怎样把转移预设交给队友共用？',
    name: 'Transfer Control Unit · TCU',
    keywords: '转移控制单元 转移控制器 导入 导出 传输控制器 压力板 PIN 自动搬运 G键',
    answer: '用 TCU 存放预设。对准控制器时，G 是把预设取回遥控器，右键是把预设送到控制器。',
    steps: [
      '先确认 TCU 没有队友在用的未备份预设。拿出 Omni Tool，切到 Advanced Transfer。',
      '把准星对准 TCU。要上传自己的一套预设就按右键；队友要取回 TCU 上的一套预设就按 G。',
      '在控制器上核对规则后手动触发一次。若服务器支持 PIN 联动，再接入压力板等触发设备。',
    ],
    tip: '同步的是整套预设。先沟通再覆盖，别把转移物品和同步规则混为一谈。',
    refs: ['tcu'],
  },
  {
    id: 'dedicated',
    category: 'transfer',
    title: '专用存储怎么存、取和合并资源？',
    name: 'Dedicated Storage · Consolidate',
    keywords:
      '专属箱 专用箱 泰克箱 专属存储 泰克专用储物箱 专用储存 专用仓库 取出数量 取货 合并冷却 Withdraw Amount cache 3秒',
    answer: '一个专用存储对应一种资源。Kav 可以设置取出数量，连续使用合并功能有冷却。',
    steps: [
      '先看储存器正面的物品图标。给目标资源准备对应的存储单元，试放少量确认计数增加。',
      '打开交互菜单找 Withdraw Amount，设置每次要取的数量。先检查背包负重和空位，尤其是从 Cache 取出时。',
      '需要归拢同类资源时使用 Consolidate。等计数更新后再操作，检查原箱和目标仓的余量。',
    ],
    tip: 'Kav 更新记录给出的默认合并冷却为 3 秒，服务器可修改。Cache 的默认提取量为最大值。',
    refs: ['changes', 'storage'],
  },
  {
    id: 'intake',
    category: 'transfer',
    title: '回家怎么把人和龙身上的资源一键入库？',
    name: 'Dedicated Storage Intake',
    keywords: '入库器 接收器 吸入器 入口 存储终端 卸货 一键存入 一键存放 自动存储 专属仓 E键',
    answer: '先准备能接收对应材料的专用仓，再用 Intake 或遥控器把物资送过去。入口本身不替代仓库。',
    steps: [
      '把 Intake 放在专用仓附近。身上带两种材料，先对入口按交互键（默认 E），看哪一种成功入库。',
      '长按 E 查看骑乘接触存入选项。启用后骑采集龙接触入口，再看龙包和目标仓的计数。',
      '也可以将 Omni Tool 切到 Dedicated Storage。左键针对瞄准的生物或容器，右键针对自己的背包。',
    ],
    tip: '某种材料留在背包时，先检查有没有对应专用仓、仓是否已满以及入口是否在作用范围内。',
    refs: ['intake', 'omni'],
  },
  {
    id: 'assistant',
    category: 'transfer',
    title: '挖矿时怎么自动丢石头？',
    name: 'Inventory Assistant',
    keywords: '背包助手 自动丢弃 自动扔 自动清包 负重 低温仓不见了 黑名单',
    answer: 'Inventory Assistant 可按规则清理物品。先把贵重品存好，只用石头测试。',
    steps: [
      '在安全的位置下龙，清点自己的背包和龙包，先把低温仓、武器和蓝图放进安全容器。',
      '打开 Omni Tool 的 Inventory Assistant，按界面选择要处理的物品和背包，只保留明确需要丢弃的石头规则。',
      '采一点石头，检查地面掉落物和背包变化。结束采集后关掉自动丢弃规则。',
    ],
    tip: '上游资料记录过按“原始品质武器”清理会连低温仓一起丢掉的情况。不要用大类过滤来试错。',
    refs: ['omni', 'controls'],
  },
  {
    id: 'aggregator',
    category: 'farm',
    title: '聚合器怎么设置自动收集和分发？',
    name: 'Item Aggregator',
    keywords:
      '物品聚合器 聚集器 物品整合器 收集器 自动化 采集器 电力 泰克发电机 供电 不工作 distribution collection',
    answer: '收集决定物品从哪里来，分发决定送到哪里。排错时先只开收集，确认物品进入聚合器再分发。',
    steps: [
      '放在生产区并检查供电状态。S+ 的聚合器需要泰克发电机，普通发电机未必能带动。',
      '只开一条收集规则，例如从熔炉收金属锭。等一个工作周期，确认聚合器中出现成品。',
      '再开启分发到对应专用仓的选项。观察下一个周期的仓库增量，确认后再逐项增加规则。',
    ],
    tip: '如果聚合器一直是空的，先看目标仓有没有增长。收集后立刻分发也会出现这种现象。',
    refs: ['aggregator'],
  },
  {
    id: 'production',
    category: 'farm',
    title: '怎么给熔炉送矿、给食槽补肉？',
    name: 'Item Aggregator · Distribution',
    keywords:
      '自动加油 燃料 自动喂食 补饲料 补子弹 自动烧铁 自动补弹 炮塔 食盆 饲料槽 分配 金属锭 木炭',
    answer: '用聚合器的分发规则为附近设备补货。矿石、燃料和熔炼成品是不同的物品，要分别设置。',
    steps: [
      '先给聚合器准备一小批原矿，打开向熔炉分发金属的选项，确认熔炉收到了矿石。',
      '单独检查燃料、电源和点火状态。需要自动取回成品时再开金属锭或木炭收集。',
      '补食槽时选食物分发，确认目标食槽有空位，食物也适合附近生物。补弹时先检查目标炮塔需要的弹种。',
    ],
    tip: '一次只测试一个目的地。若产线中途停下，按来源库存、聚合器、接收端的顺序找积压位置。',
    refs: ['aggregator'],
  },
  {
    id: 'collector',
    category: 'farm',
    title: '怎么捡粪便、蜗牛膏和未受精蛋？',
    name: 'Item Collector',
    keywords: '拾取器 捡屎 收粪 化肥 堆肥箱 蜣螂 收蛋 捡蛋 普通蛋 有机聚合物 水泥 自动捡物品',
    answer: 'Item Collector 负责特定地面产物。要收用于孵化的受精蛋，请查 Hatchery。',
    steps: [
      '把收集器放到养殖区，检查设备是否启动。上游版本可以用泰克供电或推进剂（Propellant）。',
      '先用一份粪便或普通蛋测试，观察收集器库存。支持的产物还包括蜗牛糊和凤凰掉落的珍珠。',
      '要做肥料时，检查粪便向附近蜣螂或堆肥箱的分发。用堆肥箱时记得补茅草。',
    ],
    tip: '别依赖收集器保管随手扔到地上的装备。找不到独立收集器时，检查聚合器里有没有相应选项。',
    refs: ['collector', 'aggregator'],
  },
  {
    id: 'vivarium',
    category: 'farm',
    title: '生态箱里放了龙，为什么没有产物？',
    name: 'Vivarium',
    keywords: '生态舱 生态园 饲养箱 生物箱 冷冻仓 低温舱 低温仓 收菜 产蛋 资源生产',
    answer: '上游 Vivarium 的产物由附近的聚合器收走，不会直接出现在生态箱自己的物品栏。',
    steps: [
      '放入装有生物的低温仓，先挑一种容易检查的产物，例如未受精蛋。',
      '在附近放置并启动 Item Aggregator，确认覆盖生态箱，再开启对应产物的收集。',
      '等待生产周期，查看聚合器。如果开了分发，还要检查目标专用仓。',
    ],
    tip: '想让亲本配种产受精蛋时，找 Propagator。两种设备都能放低温仓，用途不同。',
    refs: ['vivarium', 'aggregator'],
  },
  {
    id: 'hatchery',
    category: 'breed',
    title: '受精蛋怎么自动捡？孵到 1% 为什么停了？',
    name: 'Hatchery',
    keywords:
      '孵蛋 自动捡蛋 自动收蛋 收集受精蛋 孵蛋器 孵化场 孵化器 收蛋 鸟窝 渡渡鸟 蛋窝 孵化到1% 卡1% 不捡蛋 不收蛋 孵化进度 自动孵蛋 捡受精蛋',
    answer: 'S+ 孵化器会把蛋留在剩余 1% 左右，给你时间准备接生。最后一步需要玩家接手。',
    steps: [
      '把 Hatchery 放在产蛋区。上游可用泰克发电机或再生肥料（Re-Fertilizer），普通肥料不能替代。',
      '检查亲本是否产出了受精蛋。剩余孵化进度已经低至 1% 或更少的蛋，设备通常不会再捡。',
      '准备好合适温度、幼崽食物和空地，再把蛋取出来完成孵化。幼崽出生后及时认领。',
    ],
    tip: '如果落地的是未受精蛋，改查 Item Collector。若菜单只有聚合器，先查它的收蛋设置。',
    refs: ['hatchery', 'collector', 'aggregator'],
  },
  {
    id: 'nanny',
    category: 'breed',
    title: '保姆怎么喂幼崽和加留痕？',
    name: 'Nanny',
    keywords: '自动留痕 留痕度 保姆不喂 奶妈 育婴 育儿 育幼 宝宝 饿死 蜂蜜 食槽 喂养 imprint',
    answer:
      '保姆给早期幼崽送食物，并定期给范围内未成年的生物增加留痕。供电、食物和覆盖范围都要检查。',
    steps: [
      '接通电源，确认保姆已启动。S+ 资料列出普通发电机和泰克发电机，旧教程里的蜂蜜不是当前上游的必需燃料。',
      '在保姆背包放入幼崽能吃的食物。认领后检查幼崽自己的食物值有没有回升，特殊食性的生物单独确认。',
      '等一次工作周期看留痕变化。上游的送食阶段只覆盖成长前期，提前备好食槽并检查幼龙能否进食。',
    ],
    tip: '留痕有增长不代表吃得到食物。确认幼崽不会挨饿再离开，留痕上限和间隔以服务器设置为准。',
    refs: ['nanny'],
  },
  {
    id: 'mutator',
    category: 'breed',
    title: '突变器应该在交配前还是怀孕后开？',
    name: 'Mutator · Mutation Pulse',
    keywords: '变异器 突变脉冲 辐射 洗变异 叠变异 繁殖冷却 配种 催化器 胎生 卵生 修改性别',
    answer: '要让突变效果覆盖配种的关键时刻。卵生看产蛋时，胎生看交配结束、进入妊娠前。',
    steps: [
      '先看亲本的交配冷却，确认亲本都在作用范围，设备有足够消耗品且允许使用突变模式。',
      '选 Mutation Pulse，触发后检查亲本状态图标。安排交配，让产蛋或受孕发生在效果结束前。',
      '胎生动物已开始妊娠后，再补一次脉冲无法改变这一胎。等下一次配种再调整时机。',
    ],
    tip: 'Kav 允许服务器关闭突变器。脉冲消耗、效果叠加和持续时间以当前地图为准。',
    refs: ['mutator', 'changes'],
  },
  {
    id: 'propagator',
    category: 'breed',
    title: '低温仓里的龙怎么配种？',
    name: 'Propagator',
    keywords:
      '繁育器 培育器 配种机 繁殖机 繁殖器 冷冻仓 低温舱 舱内繁殖 prepare dinos start breeding 交配',
    answer: '同种亲本放进 Propagator，先准备亲本，再打开配种设置。更换低温仓后要重新准备。',
    steps: [
      '准备能量元素和装有同种亲本的低温仓，放入设备并留空格收蛋。先用一公一母验证。',
      '启动设备，点 Prepare Dinos for Breeding。检查物种、性别和冷却，再点 Start Breeding。',
      '第一次先不选额外效果，检查费用和产出。若临时改性别或加突变，先确认每次配种额外消耗。',
    ],
    tip: 'Kav 可单独禁用 Propagator。仓里的龙只是要产普通资源时，应该查 Vivarium。',
    refs: ['propagator', 'changes'],
  },
  {
    id: 'scan',
    category: 'tek',
    title: '怎么扫描野生龙？为什么只看见等级没有坐标？',
    name: 'Tek Transmitter · Dino Scan',
    keywords:
      '寻龙器 扫描仪 找龙 寻龙 扫龙 扫描器 扫描恐龙 恐龙扫描 泰克发射器 泰克传送器 传输器 坐标 野龙 侦测器 地图 scanner',
    answer: '在泰克传送器交互轮盘里找 Dino Scan。能看列表、坐标、地图标记和属性是不同的解锁阶段。',
    steps: [
      '确认使用的是支持扫描的模组版 Transmitter，并检查泰克发电机供电。打开交互轮盘选择 Dino Scan。',
      '选物种，先按等级缩小范围，再看坐标或地图选项是否可用。看到坐标时记下纬度和经度。',
      '只能终端访问或功能不全时，先核对已放置的传送器数量和实际供电覆盖，再查本服扫描限制。',
    ],
    tip: 'Kav 修复过打开扫描器时掉线的问题。若仍被踢，记录地图、物种和提示，避免连续重复扫描。',
    refs: ['scanner', 'changes'],
  },
  {
    id: 'scan-power',
    category: 'tek',
    title: '寻龙器的台数和供电强度怎么算？',
    name: 'Transmitter Power',
    keywords: '扫描等级 扫描功率 发电机数量 能量等级 扫描范围 远程坐标 透视 看属性 几台',
    answer: 'S+ 资料把已放置的传送器台数和发电机覆盖形成的扫描功率分开计算。',
    steps: [
      '按上游台数顺序，1 台对应终端，2 台基础扫描，3 台坐标，4 台地图，5 台属性，6 台遥控器远程坐标。',
      '另算功率时，逐台数有几台泰克发电机覆盖，再把数字相加。例如 5 台传送器都被同样的 4 台发电机覆盖，合计为 20。',
      '新建前先看实际扫描菜单。若某一台不在电力范围内，就不能按全部覆盖计算。',
    ],
    tip: '这些数字来自 S+ 上游，不能据此保证本服会开启所有层级。先用已有设备核对，避免浪费元素。',
    refs: ['scanner'],
  },
  {
    id: 'teleport',
    category: 'tek',
    title: '遥控传送和寻龙用的是同一座建筑吗？',
    name: 'Teleporter · Omni Tool',
    keywords: '传送门 传送台 瞬移 传送点 个人传送 传送阵 传送器不能传送 跨服',
    answer: '基地间瞬移找 Teleporter，扫描野龙和方舟上传找 Transmitter。两者英文名只差几个字母。',
    steps: [
      '拿出 Omni Tool，选 Teleporter。先核实你能使用目标传送台，再检查供电。',
      '上游普通遥控传送需要可访问的传送台，且至少有两台泰克发电机为它供电。按工具提示打开目的地列表。',
      '如果想找野龙，换到 Transmitter 的 Dino Scan。要跨地图转服则走服务器的传服流程。',
    ],
    tip: '遥控传送不能解除服务器的物品上传限制。',
    refs: ['omni', 'scanner'],
  },
];

// 标题作为分享链接，调整说明顺序时保持不变。
const catalog = manual
  .split(/^## /m)
  .slice(1)
  .flatMap((section): Entry[] => {
    const [heading = '', ...blocks] = section.split(/^### /m);
    const group = heading.trim();
    return blocks.map((block) => {
      const [name = '', title = '', description, usage] = block
        .replaceAll('**', '')
        .replaceAll('`', '')
        .split(/^(?:中文名|中文描述|用法)：/m)
        .map((part) => part.trim());
      const steps = usage
        ? usage
            .split(/\n+/)
            .map((line) => line.replace(/^- /, '').trim())
            .filter(Boolean)
        : [];
      return {
        id: 'manual-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
        category: description ? 'devices' : 'parts',
        name: name.trim(),
        title,
        keywords: [group, title.replace('悬浮', '浮空'), title.replace('悬浮', '浮动')].join(' '),
        answer: [group, description].filter(Boolean).join(' · '),
        steps,
        refs: ['workshop'],
      };
    });
  });
export const entries: Entry[] = [...questions, ...catalog];
