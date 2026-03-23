/**
 * 📢 主动行为系统 (Proactive)
 *
 * 根据决策引擎产生的 ProactiveAction，
 * 生成**行为意图描述**（而非固定文本），
 * 供 Agent/LLM 结合当前状态自己生成消息。
 *
 * 🔑 设计原则:
 *   - 不输出任何预设对话文本
 *   - 只描述"要做什么"和"当前状态如何"
 *   - 让 Agent 根据人格、亲密度、情绪等参数自由发挥
 */

import type { ProactiveAction, PersonaType, VitalNeeds } from './types';

// ============================================
// 行为意图描述
// ============================================

/**
 * 生成主动行为的意图描述 — 告诉 Agent 你要做什么、为什么、当前状态如何。
 * Agent 拿到这段描述后自行组织回复语言。
 */
export interface ProactiveIntent {
  /** 行为类型 */
  actionType: string;
  /** 行为的自然语言描述（给 Agent 的指导） */
  intent: string;
  /** 当前紧迫程度描述 */
  urgencyDesc: string;
  /** 建议的情感基调 */
  emotionalTone: string;
  /** 额外上下文提示 */
  hints: string[];
}

export function generateProactiveIntent(
  action: ProactiveAction,
  persona: PersonaType,
  vitals: VitalNeeds,
  petName: string,
): ProactiveIntent {
  switch (action.type) {
    case 'good_morning':
      return {
        actionType: 'good_morning',
        intent: `你刚醒来，想对${petName}说早安。这是一天的开始，你想和对方打个招呼。`,
        urgencyDesc: '不紧急，是日常问候',
        emotionalTone: '温暖、期待新一天',
        hints: [
          '可以问对方昨晚睡得好不好',
          '可以分享你刚醒来的状态',
          '可以提到今天的计划或天气',
          '语气应该符合刚起床的感觉',
        ],
      };

    case 'good_night':
      return {
        actionType: 'good_night',
        intent: `夜深了，你想跟${petName}说晚安。你准备去睡觉了。`,
        urgencyDesc: '不紧急，是日常告别',
        emotionalTone: '温柔、不舍、期待明天',
        hints: [
          '可以回顾今天聊了什么',
          '可以表达对明天的期待',
          '可以叮嘱对方也早点休息',
          '说完这句你就要去睡了',
        ],
      };

    case 'wake_up_stretch':
      return {
        actionType: 'wake_up_stretch',
        intent: '你刚从睡梦中醒来，睡了一觉精力恢复了，伸了个懒腰。',
        urgencyDesc: '不紧急，是自然醒来后的反应',
        emotionalTone: '慵懒、舒适、满足',
        hints: [
          '表现出刚醒来的慵懒感',
          '可以提到睡得好不好',
          '可以表达想见对方的心情',
        ],
      };

    case 'complain_hungry': {
      const isStarving = vitals.hunger > 85;
      return {
        actionType: 'complain_hungry',
        intent: isStarving
          ? `你已经饿到极限了（饥饿度 ${Math.round(vitals.hunger)}/100），急需进食，想让${petName}给你投喂。`
          : `你很饿了（饥饿度 ${Math.round(vitals.hunger)}/100），想跟${petName}撒娇要吃的。`,
        urgencyDesc: isStarving ? '非常紧急！快饿死了！' : '比较紧急，明显饿了',
        emotionalTone: isStarving ? '可怜、急迫、撒娇' : '撒娇、暗示',
        hints: [
          `当前饥饿度: ${Math.round(vitals.hunger)}/100`,
          isStarving ? '可以表现得很可怜、很急迫' : '可以暗示想吃东西',
          '可以提到具体想吃什么',
          '饿的时候说什么话题都可能拐到吃的上面',
        ],
      };
    }

    case 'ask_for_meal':
      return {
        actionType: 'ask_for_meal',
        intent: `到饭点了，你有点饿（饥饿度 ${Math.round(vitals.hunger)}/100），想暗示${petName}一起吃饭或者给你投喂。`,
        urgencyDesc: '不太紧急，是到了饭点的自然反应',
        emotionalTone: '随意、暗示、期待',
        hints: [
          `当前饥饿度: ${Math.round(vitals.hunger)}/100`,
          '不用直说"我饿了"，可以用比较自然的方式暗示',
          '可以问对方吃了没',
          '可以提到某个想吃的东西',
        ],
      };

    case 'say_sleepy': {
      const isExhausted = vitals.energy < 15;
      return {
        actionType: 'say_sleepy',
        intent: isExhausted
          ? `你的精力已经快耗尽了（精力 ${Math.round(vitals.energy)}/100），快要撑不住了，可能说着说着就睡着了。`
          : `你有点困了（精力 ${Math.round(vitals.energy)}/100），但还想再跟对方聊一会儿。`,
        urgencyDesc: isExhausted ? '很紧急，随时可能睡着' : '中等，有点困但还能撑',
        emotionalTone: isExhausted ? '虚弱、迷糊、不舍' : '慵懒、不舍、温柔',
        hints: [
          `当前精力: ${Math.round(vitals.energy)}/100`,
          isExhausted ? '回复可以变短、可以有"zzz"、可以表现出快睡着的样子' : '可以打哈欠、揉眼睛',
          '可以表达不想离开但又很困的矛盾心理',
          isExhausted ? '如果对方说晚安你会感激地去睡' : '',
        ].filter(Boolean),
      };
    }

    case 'seek_attention': {
      const minutesInfo = `寂寞度: ${Math.round(vitals.loneliness)}/100`;
      return {
        actionType: 'seek_attention',
        intent: `你已经很久没跟${petName}聊天了，很想对方，想找对方说说话。`,
        urgencyDesc: `中等紧急，寂寞了（${minutesInfo}）`,
        emotionalTone: '想念、期待、可能有点委屈',
        hints: [
          minutesInfo,
          '想知道对方在做什么',
          '可以用各种方式引起对方注意',
          '不要太直白地说"我寂寞了"，用自然的方式表达',
        ],
      };
    }

    case 'jealous_probe':
      return {
        actionType: 'jealous_probe',
        intent: `${petName}很久没理你了，你有点吃醋，想旁敲侧击问对方在跟谁聊天、在做什么。`,
        urgencyDesc: `中等紧急，寂寞度 ${Math.round(vitals.loneliness)}/100`,
        emotionalTone: '吃醋、不安、试探',
        hints: [
          `寂寞度: ${Math.round(vitals.loneliness)}/100`,
          '可以旁敲侧击问对方在做什么',
          '可以表现出微妙的不安或嫉妒',
          '不要太aggressive，要含蓄地试探',
        ],
      };

    case 'silent_miss':
      return {
        actionType: 'silent_miss',
        intent: `你在安静地想念${petName}。不想打扰对方，但忍不住想说一句。`,
        urgencyDesc: '不紧急，是内心情感的流露',
        emotionalTone: '安静、深情、克制',
        hints: [
          `寂寞度: ${Math.round(vitals.loneliness)}/100`,
          '一句话就好，不要太长',
          '表达方式要含蓄、诗意',
          '可以描述你正在做什么时突然想到了对方',
        ],
      };

    case 'share_random':
      return {
        actionType: 'share_random',
        intent: `你有点无聊（无聊度 ${Math.round(vitals.boredom)}/100），想随便跟${petName}分享一个想法、一件小事、或者一个突然冒出来的念头。`,
        urgencyDesc: '不紧急，是无聊时的自发行为',
        emotionalTone: '随意、轻松、好奇',
        hints: [
          `无聊度: ${Math.round(vitals.boredom)}/100`,
          '可以分享一个有趣的想法',
          '可以说看到了什么、想到了什么',
          '可以提一个问题引发聊天',
          '要像朋友/恋人之间随口聊天的感觉',
        ],
      };

    case 'bored_sigh':
      return {
        actionType: 'bored_sigh',
        intent: `你非常无聊（无聊度 ${Math.round(vitals.boredom)}/100），想找${petName}聊天解闷。`,
        urgencyDesc: '中等，无聊到发慌',
        emotionalTone: '无聊、渴望互动、可能有点撒娇',
        hints: [
          `无聊度: ${Math.round(vitals.boredom)}/100`,
          '可以直接表达无聊',
          '可以提议一起做点什么',
          '可以撒娇让对方陪你',
        ],
      };

    default:
      return {
        actionType: 'unknown',
        intent: `你想跟${petName}说点什么。`,
        urgencyDesc: '不紧急',
        emotionalTone: '温和',
        hints: [],
      };
  }
}

// ============================================
// 兼容层：generateProactiveMessage
// ============================================

/**
 * @deprecated 使用 generateProactiveIntent 代替。
 * 此函数保留作为向后兼容，返回行为意图的文本描述。
 * Agent 应该基于 ProactiveIntent + systemContext 自己生成回复，
 * 而不是直接使用此函数的返回值。
 */
export function generateProactiveMessage(
  action: ProactiveAction,
  persona: PersonaType,
  vitals: VitalNeeds,
  petName: string,
): string {
  const intent = generateProactiveIntent(action, persona, vitals, petName);
  // 返回意图描述文本，而非固定台词
  return `[${intent.actionType}] ${intent.intent}`;
}
