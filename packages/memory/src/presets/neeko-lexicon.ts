import type { DomainLexicon } from '../contracts/ports.js';

/**
 * Neeko's injectable DomainLexicon preset. All Neeko-specific regexes, cue
 * vocabularies and bridge routing live here rather than inside engine logic.
 */
export const NEEKO_DOMAIN_LEXICON: DomainLexicon = {
  id: 'neeko-lexicon-v1',

  workModeRegex:
    /(?:\bpr\b|\bci\b|\bgit\b|\bapi\b|\bsql\b|\btypescript\b|\bvitest\b|\bdebug\b|\bdeploy\b|\bissue\b|代码|报错|编译|构建|测试|合并|审批|仓库|邮件|部署|接口|文档审阅|修一下|看下.*pr|看下.*ci|pull request)/i,
  fatigueOrPostponeRegex:
    /(?:好累|累了|改天|下次|明天再|不想写|懒得|拖延|没时间|好忙|算了|疲惫|tired|later|procrastinat|exhausted)/i,
  distressOrSupportRegex:
    /(?:好烦|烦死了?|开会|压力大|吵架|被否决|委屈|难受|崩溃|失眠|睡不着|别说大道理|别讲道理|只要陪|太长了|直接说重点|心情不好|郁闷|焦虑|annoying|stressed|argument|rejected|insomnia|just listen)/i,
  giftOrKeepsakeRegex:
    /(?:送你|给你的|借你|留下的|那个东西|小东西|小物件|礼物|摆件|杯子|耳机|答应过|gift|keepsake|promised)/i,
  historyOrRelationshipRegex:
    /(?:还记得|那次|那天|我们之间|关系|以前聊过|remember when|that time)/i,
  worldRuleRegex:
    /(?:规则|规矩|约定好|暗号|密码|禁忌|不能|必须|阁楼|loft|房间|猫娘|姐妹|helia|aris|xenia|kira|world rule|safe word)/i,
  roleConsistencyRegex:
    /(?:你在干嘛|平时|你喜欢|原则|底线|怎么看我|傲娇|口是心非|你的性格|你自己|what do you do|your principles)/i,
  bareGreetingRegex:
    /^(?:早安?|晚安?|你好|哈喽|嗨|在吗|hi|hello|hey|morning|good night)[！!。.~～\s]*$/i,

  resolutionCueRegex:
    /(?:搞定了|完成了|写完了|做完了|已经写好|已经解决|解决了|不用提醒|取消提醒|别提醒了|算了不写了|不用了|已经(?:把.+?)?(?:修好|弄好|办好|处理完|搞定|改好|装好)|终于(?:把.+?)?(?:修好|弄好|办好|搞定|完成了?)|done|finished|completed|resolved)/i,

  privateCompanionSlots: new Set<string>([
    'user.somatic_trace',
    'user.psychology_pattern',
    'user.support_pattern',
    'relationship.emotional_residue',
    'shared.emotional_event',
  ]),

  situationalBridges: [
    {
      axis: 'fatigue_open_loop',
      pattern:
        /(?:好累|累了|改天|下次|明天再|不想写|懒得|拖延|没时间|好忙|算了|疲惫|tired|later|procrastinat|exhausted)/i,
      slotKeys: ['relationship.open_loop', 'user.goal', 'relationship.gift'],
      boost: 3.4,
      preferUnresolvedItems: true,
      excludeInWorkMode: true,
    },
    {
      axis: 'distress_support',
      pattern:
        /(?:好烦|烦死了?|开会|压力大|吵架|被否决|委屈|难受|崩溃|失眠|睡不着|别说大道理|别讲道理|只要陪|太长了|直接说重点|心情不好|郁闷|焦虑|annoying|stressed|argument|rejected|insomnia|just listen)/i,
      slotKeys: [
        'user.support_pattern',
        'user.psychology_pattern',
        'user.preference_interaction',
        'relationship.emotional_residue',
        'shared.emotional_event',
      ],
      boost: 3.2,
    },
    {
      axis: 'gift',
      pattern:
        /(?:送你|给你的|借你|留下的|那个东西|小东西|小物件|礼物|摆件|杯子|耳机|答应过|gift|keepsake|promised)/i,
      slotKeys: ['relationship.gift', 'relationship.turning_point', 'relationship.open_loop'],
      boost: 3.4,
      preferUnresolvedItems: true,
    },
    {
      axis: 'gift',
      pattern: /(?:还记得|那次|那天|我们之间|关系|以前聊过|remember when|that time)/i,
      slotKeys: ['relationship.turning_point', 'relationship.stage', 'shared.emotional_event'],
      boost: 3.0,
    },
    {
      axis: 'world_rule',
      pattern:
        /(?:规则|规矩|约定好|暗号|密码|禁忌|不能|必须|阁楼|loft|房间|猫娘|姐妹|helia|aris|xenia|kira|world rule|safe word)/i,
      slotKeys: ['relationship.framework', 'shared.storyworld_state', 'shared.storyworld_open_loop'],
      boost: 3.2,
    },
    {
      axis: 'role',
      pattern:
        /(?:你在干嘛|平时|你喜欢|原则|底线|怎么看我|傲娇|口是心非|你的性格|你自己|what do you do|your principles)/i,
      slotKeys: [
        'role.values_principles',
        'role.affection_style',
        'role.life_pattern',
        'role.inner_landscape',
        'role.goal',
      ],
      boost: 3.0,
    },
  ],

  recencyCorrectionPatterns: [
    /(?:其实|别再|不用(?:再|提醒|了)|改了|换成|现在改|不再|取消|我刚刚说|我刚才说|刚改|更正|澄清|以后别|说错了)/,
    /(?<!是)不是[^？?\n]{1,20}(?:而是|，\s*是|，\s*改)|(?:^|[，,。！\s])不是(?:的|这个|那个)[，,。\s]/,
    /(?:actually|never mind|stop reminding|cancel that|i changed my mind|correction)/i,
  ],

  workingSelfCues: {
    'relationship.open_loop|user.goal': ['好累', '累了', '改天', '拖延', '没时间', '好忙'],
    'relationship.emotional_residue|user.somatic_trace|shared.emotional_event': [
      '在吗',
      '怎么了',
      '想你',
      '刚才',
      '睡觉',
    ],
  },

  preferenceReversalCueRegex:
    /(?:戒(?:了|掉)?|改喝|改成|换成|改为|换喝|不再(?:喝|吃|用|喜欢|爱)?|不(?:喝|吃|用)了|别(?:再)?(?:提|说|推荐|喝|吃)|换了|替换成|改口|switch(?:ed)?\s+to|quit|no\s+longer|instead)/i,
  preferenceStatementRegex:
    /(?:我|主人)?(?:很|最|特别|比较|平时|一直|最近|现在)?(?:喜欢|爱|偏好|更爱|习惯)(?:喝|吃|用|看|听|玩)?([^，。,.!！？?；;\n]{1,24})/,
  preferenceNegationRegex:
    /(?:不(?:再)?(?:喝|吃|用|喜欢|爱|想要)|戒(?:掉)?|别(?:再)?(?:提|说|推荐|喝|吃)|停止|放弃)([^，。,.!！？?；;改换]{1,20})/i,
  preferenceExtractionRegex:
    /(?:改(?:喝|成|用|吃)|换成|改为|现在(?:喝|吃|用|喜欢|偏好)|以后(?:喝|吃|用)|开始(?:喝|吃|用))([^，。,.!！？?；;\n]{1,30})/i,
  commitmentCueRegex:
    /(?:记得|提醒我?|别忘(?:了)?|约定|答应|待办|todo|回头(?:要|记得|再)?|晚点(?:要)?|改天(?:要)?|明天(?:上午|下午|晚上)?(?:要|记得|得)?|后天(?:要|记得)?|周末(?:要|得|记得)?|下周(?:要|得|记得)?|待会(?:儿)?(?:要|记得)?)/i,
  commitmentExtractionRegex:
    /(?:提醒我?|记得|别忘(?:了)?|答应过?|约定好?|待办[:：]?|todo[:：]?)\s*([^。！？!?\n]{2,80})/i,
  situationalScopeRules: [
    {
      scope: 'work',
      pattern:
        /(?:工作|上班|加班|代码|编程|报错|编译|PR|CI|评审|会议|老板|需求|项目|面试|部署)/i,
    },
    {
      scope: 'late_night',
      pattern: /(?:熬夜|深夜|凌晨|半夜|通宵|晚睡|夜里)/,
    },
    {
      scope: 'morning',
      pattern: /(?:早上|上午|清晨|起床|早餐)/,
    },
    {
      scope: 'weekend',
      pattern: /(?:周末|周六|周日|假期|放假)/,
    },
    {
      scope: 'companion',
      pattern: /(?:陪我|抱抱|亲亲|想你|撒娇|安慰|摸头)/,
    },
  ],
  preferenceSynonyms: [
    ['咖啡', '冰美式', '美式', '黑咖啡', '拿铁', '摩卡', 'coffee', 'espresso'],
    ['茶', '热茶', '乌龙茶', '大麦茶', '热大麦茶', '麦茶', 'tea', 'barley'],
    ['奶茶', '奶盖', '甜饮'],
    ['酒', '啤酒', '红酒', '白酒', 'alcohol', 'beer', 'wine'],
    ['辣', '麻辣', '辛辣', 'spicy'],
    ['甜', '甜食', '蛋糕', '巧克力', 'candy', 'sweet'],
    ['汽水', '可乐', '雪碧', '气泡水', 'soda'],
  ],
  liveDeltaPreferenceCues: [
    '喝点什么',
    '想喝什么',
    '喝什么',
    '提神',
    '提提神',
    '好困',
    '困了',
    '渴了',
    '推荐',
    '热饮',
    '饮品',
    '饮料',
    '改口',
    '偏好',
  ],
  liveDeltaOpenLoopCues: [
    '好累',
    '累了',
    '改天',
    '拖延',
    '没时间',
    '好忙',
    '提醒',
    '待办',
    '约定',
    '答应',
    '回头',
    '晚点',
  ],
  milestoneKeywordsRegex:
    /(?:里程碑|纪念|周年|约定过|暗号|信物|一起完成|第一次|大事件|重要约定|milestone|anniversary|keepsake|promise)/i,
  milestoneSlotKeys: ['relationship.turning_point', 'relationship.gift', 'shared.emotional_event'],
};

export const PRIVATE_COMPANION_SLOTS: ReadonlySet<string> =
  NEEKO_DOMAIN_LEXICON.privateCompanionSlots ?? new Set<string>();

export function resolveLexicon(lexicon?: DomainLexicon): Required<Pick<
  DomainLexicon,
  | 'workModeRegex'
  | 'fatigueOrPostponeRegex'
  | 'distressOrSupportRegex'
  | 'giftOrKeepsakeRegex'
  | 'historyOrRelationshipRegex'
  | 'worldRuleRegex'
  | 'roleConsistencyRegex'
  | 'bareGreetingRegex'
  | 'resolutionCueRegex'
  | 'privateCompanionSlots'
  | 'situationalBridges'
  | 'recencyCorrectionPatterns'
  | 'workingSelfCues'
  | 'preferenceReversalCueRegex'
  | 'preferenceStatementRegex'
  | 'preferenceNegationRegex'
  | 'preferenceExtractionRegex'
  | 'commitmentCueRegex'
  | 'commitmentExtractionRegex'
  | 'situationalScopeRules'
  | 'preferenceSynonyms'
  | 'liveDeltaPreferenceCues'
  | 'liveDeltaOpenLoopCues'
  | 'milestoneKeywordsRegex'
  | 'milestoneSlotKeys'
>> {
  return {
    workModeRegex: lexicon?.workModeRegex ?? NEEKO_DOMAIN_LEXICON.workModeRegex!,
    fatigueOrPostponeRegex:
      lexicon?.fatigueOrPostponeRegex ?? NEEKO_DOMAIN_LEXICON.fatigueOrPostponeRegex!,
    distressOrSupportRegex:
      lexicon?.distressOrSupportRegex ?? NEEKO_DOMAIN_LEXICON.distressOrSupportRegex!,
    giftOrKeepsakeRegex:
      lexicon?.giftOrKeepsakeRegex ?? NEEKO_DOMAIN_LEXICON.giftOrKeepsakeRegex!,
    historyOrRelationshipRegex:
      lexicon?.historyOrRelationshipRegex ?? NEEKO_DOMAIN_LEXICON.historyOrRelationshipRegex!,
    worldRuleRegex: lexicon?.worldRuleRegex ?? NEEKO_DOMAIN_LEXICON.worldRuleRegex!,
    roleConsistencyRegex:
      lexicon?.roleConsistencyRegex ?? NEEKO_DOMAIN_LEXICON.roleConsistencyRegex!,
    bareGreetingRegex: lexicon?.bareGreetingRegex ?? NEEKO_DOMAIN_LEXICON.bareGreetingRegex!,
    resolutionCueRegex: lexicon?.resolutionCueRegex ?? NEEKO_DOMAIN_LEXICON.resolutionCueRegex!,
    privateCompanionSlots:
      lexicon?.privateCompanionSlots ?? NEEKO_DOMAIN_LEXICON.privateCompanionSlots!,
    situationalBridges:
      lexicon?.situationalBridges ?? NEEKO_DOMAIN_LEXICON.situationalBridges!,
    recencyCorrectionPatterns:
      lexicon?.recencyCorrectionPatterns ?? NEEKO_DOMAIN_LEXICON.recencyCorrectionPatterns!,
    workingSelfCues: lexicon?.workingSelfCues ?? NEEKO_DOMAIN_LEXICON.workingSelfCues!,
    preferenceReversalCueRegex:
      lexicon?.preferenceReversalCueRegex ?? NEEKO_DOMAIN_LEXICON.preferenceReversalCueRegex!,
    preferenceStatementRegex:
      lexicon?.preferenceStatementRegex ?? NEEKO_DOMAIN_LEXICON.preferenceStatementRegex!,
    preferenceNegationRegex:
      lexicon?.preferenceNegationRegex ?? NEEKO_DOMAIN_LEXICON.preferenceNegationRegex!,
    preferenceExtractionRegex:
      lexicon?.preferenceExtractionRegex ?? NEEKO_DOMAIN_LEXICON.preferenceExtractionRegex!,
    commitmentCueRegex: lexicon?.commitmentCueRegex ?? NEEKO_DOMAIN_LEXICON.commitmentCueRegex!,
    commitmentExtractionRegex:
      lexicon?.commitmentExtractionRegex ?? NEEKO_DOMAIN_LEXICON.commitmentExtractionRegex!,
    situationalScopeRules:
      lexicon?.situationalScopeRules ?? NEEKO_DOMAIN_LEXICON.situationalScopeRules!,
    preferenceSynonyms: lexicon?.preferenceSynonyms ?? NEEKO_DOMAIN_LEXICON.preferenceSynonyms!,
    liveDeltaPreferenceCues:
      lexicon?.liveDeltaPreferenceCues ?? NEEKO_DOMAIN_LEXICON.liveDeltaPreferenceCues!,
    liveDeltaOpenLoopCues:
      lexicon?.liveDeltaOpenLoopCues ?? NEEKO_DOMAIN_LEXICON.liveDeltaOpenLoopCues!,
    milestoneKeywordsRegex:
      lexicon?.milestoneKeywordsRegex ?? NEEKO_DOMAIN_LEXICON.milestoneKeywordsRegex!,
    milestoneSlotKeys: lexicon?.milestoneSlotKeys ?? NEEKO_DOMAIN_LEXICON.milestoneSlotKeys!,
  };
}
