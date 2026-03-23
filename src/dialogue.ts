/**
 * 💬 对话系统 (Dialogue)
 *
 * 🔑 核心设计原则:
 *   - 不输出任何预设对话文本
 *   - 只生成完整的状态上下文，让 Agent/LLM 自己决定怎么说
 *   - 上下文中包含：人格描述、说话风格、当前情绪、生理状态、关系等级、行为指导
 */

import type { Mood, PersonaType, VitalNeeds, SoulmateState, RelationshipLevel } from './types';
import { PERSONA_TRAITS, LEVEL_NAMES, LEVEL_THRESHOLDS } from './personas';
import { ACHIEVEMENTS } from './achievements';
import { generateMoodContext, MOOD_EMOJI } from './emotion';
import { formatVitals, summarizeVitals } from './vitals';

// ============================================
// LLM 上下文生成（核心！）
// ============================================

/**
 * 生成注入 LLM system prompt 的完整状态上下文。
 * 这段文本告诉 AI 当前角色的一切状态，让 AI 自然地生成回复。
 *
 * 🔑 现在包含了完整的人格描述和说话风格指导，
 *    不再依赖预设台词模板。
 */
export function buildStateContext(state: SoulmateState): string {
  const { vitals, emotion, currentPersona, isSleeping } = state;
  const persona = PERSONA_TRAITS[currentPersona];
  const summary = summarizeVitals(vitals);

  const moodContext = generateMoodContext(emotion.primaryMood, emotion.moodIntensity, vitals);

  const sections: string[] = [
    `## 你的人格`,
    `- 类型: ${persona.emoji} ${persona.name}`,
    `- 性格: ${persona.description}`,
    `- 说话风格: ${persona.speakingStyle}`,
    '',
    `## 当前状态`,
    `- 情绪: ${MOOD_EMOJI[emotion.primaryMood]} ${emotion.primaryMood} (强度 ${Math.round(emotion.moodIntensity)}/100)`,
    `- 关系等级: Lv.${state.level} ${LEVEL_NAMES[state.level]}`,
    `- 亲密度: ${state.intimacy}/100`,
    `- 连续互动: ${state.streak} 天`,
    `- 对方称呼: ${state.petName}`,
    '',
    `## 你的身体状态`,
    `- 饥饿度: ${Math.round(vitals.hunger)}/100 ${summary.isStarving ? '⚠️ 快饿死了！' : summary.isHungry ? '🟡 饿了' : '✅ 正常'}`,
    `- 精力值: ${Math.round(vitals.energy)}/100 ${summary.isExhausted ? '⚠️ 快撑不住了！' : summary.isTired ? '🟡 有点累' : '✅ 正常'}`,
    `- 无聊度: ${Math.round(vitals.boredom)}/100 ${summary.isVeryBored ? '🟡 很无聊' : '✅ 正常'}`,
    `- 寂寞度: ${Math.round(vitals.loneliness)}/100 ${summary.isVeryLonely ? '⚠️ 非常想对方' : summary.isLonely ? '🟡 有点寂寞' : '✅ 正常'}`,
    '',
    `## 情绪细节`,
    `- 耐心: ${Math.round(emotion.patience)}/100`,
    `- 好感温度: ${Math.round(emotion.affection)}/100`,
    `- 烦躁值: ${Math.round(emotion.irritation)}/100`,
    '',
    `## 行为指导`,
    moodContext,
  ];

  // 亲密度影响行为
  if (state.intimacy < 20) {
    sections.push('');
    sections.push('💡 你们刚认识，说话可以保持一些距离感，不要太亲密。称呼可以正式一些。');
  } else if (state.intimacy >= 80) {
    sections.push('');
    sections.push('💡 你们非常亲密了，可以更加放松、甜蜜、偶尔撒娇或调情。');
  }

  // 睡眠特殊指令
  if (isSleeping) {
    sections.push('');
    sections.push('⚠️ 你正在睡觉。被吵醒时只会迷糊地回应（很短、含糊、带"zzz"），不会正常对话。如果被反复打扰你会不高兴。');
  }

  // 耐心值很低时的特殊指令
  if (emotion.patience < 30) {
    sections.push('');
    sections.push('⚠️ 你的耐心值很低，回复可能会有点不耐烦或敷衍。');
  }

  return sections.join('\n');
}

// ============================================
// 回复上下文（替代 getTemplateResponse）
// ============================================

/**
 * 为用户消息生成回复上下文。
 *
 * 🔑 不再返回预设文本！
 * 返回的是一个结构化的上下文对象，告诉 Agent：
 *   - 当前应该以什么情绪/状态回复
 *   - 需要注意的特殊情况
 *   - 行为指导
 *
 * Agent 拿到这些后自行组织语言。
 */
export interface ReplyContext {
  /** 完整的 system prompt 上下文 */
  systemContext: string;
  /** 当前情绪 */
  mood: Mood;
  /** 当前人格 */
  persona: PersonaType;
  /** 是否在睡觉 */
  isSleeping: boolean;
  /** 回复应该关注的重点 */
  focusPoints: string[];
  /** 人格描述（方便 Agent 快速获取） */
  personaDescription: string;
  /** 说话风格（方便 Agent 快速获取） */
  speakingStyle: string;
}

export function buildReplyContext(state: SoulmateState): ReplyContext {
  const persona = PERSONA_TRAITS[state.currentPersona];
  const summary = summarizeVitals(state.vitals);
  const focusPoints: string[] = [];

  // 确定回复应该关注的重点（最突出的 1-2 个状态）
  if (state.isSleeping) {
    focusPoints.push('你正在睡觉，被吵醒了，回复要迷糊、简短、含"zzz"');
  }
  if (summary.isStarving) {
    focusPoints.push(`你快饿死了（饥饿度 ${Math.round(state.vitals.hunger)}），话题会拐到吃的上面`);
  } else if (summary.isHungry) {
    focusPoints.push(`你有点饿（饥饿度 ${Math.round(state.vitals.hunger)}），可能会暗示想吃东西`);
  }
  if (summary.isExhausted) {
    focusPoints.push(`你精力快耗尽了（精力 ${Math.round(state.vitals.energy)}），回复要短、可能打错字`);
  } else if (summary.isTired) {
    focusPoints.push(`你有点累（精力 ${Math.round(state.vitals.energy)}），可能会打哈欠`);
  }
  if (summary.isVeryLonely) {
    focusPoints.push(`你非常想对方（寂寞度 ${Math.round(state.vitals.loneliness)}），会表现得粘人或吃醋`);
  }
  if (summary.isVeryBored) {
    focusPoints.push(`你很无聊（无聊度 ${Math.round(state.vitals.boredom)}），想找话题聊`);
  }
  if (state.emotion.irritation > 60) {
    focusPoints.push(`你有点烦躁（烦躁值 ${Math.round(state.emotion.irritation)}），回复可能简短敷衍`);
  }

  if (focusPoints.length === 0) {
    focusPoints.push('状态正常，根据对方消息自然回复即可');
  }

  return {
    systemContext: buildStateContext(state),
    mood: state.emotion.primaryMood,
    persona: state.currentPersona,
    isSleeping: state.isSleeping,
    focusPoints,
    personaDescription: persona.description,
    speakingStyle: persona.speakingStyle,
  };
}

// ============================================
// 兼容层: getTemplateResponse
// ============================================

/**
 * @deprecated 使用 buildReplyContext 代替。
 * 此函数不再返回预设文本，而是返回行为指导描述。
 * Agent 应该基于 buildReplyContext 的完整上下文自己生成回复。
 */
export function getTemplateResponse(state: SoulmateState): string {
  const ctx = buildReplyContext(state);
  // 返回焦点描述而非固定台词
  return `[回复指导] ${ctx.focusPoints.join('；')}`;
}

// ============================================
// 问候语
// ============================================

/**
 * @deprecated Agent 应该根据 buildStateContext 自己生成问候语。
 * 此函数保留作为向后兼容，返回问候行为描述。
 */
export function getGreeting(persona: PersonaType): string {
  const traits = PERSONA_TRAITS[persona];
  return `[问候] 以 ${traits.name} 的风格跟对方打招呼`;
}

// ============================================
// 关系卡片（纯展示型，保留格式化文本）
// ============================================

export function generateCard(state: SoulmateState, userName: string, agentName: string): string {
  const levelName = LEVEL_NAMES[state.level];
  const progressBar =
    '█'.repeat(Math.floor(state.intimacy / 10)) +
    '░'.repeat(10 - Math.floor(state.intimacy / 10));

  const rarityStars = state.level === 5 ? 'SSR' : state.level >= 4 ? 'SR' : state.level >= 3 ? 'R' : 'N';

  const innerWidth = 39;
  const pad = (text: string) => `║  ${text}`.padEnd(innerWidth + 1) + '║';

  return [
    '╔═══════════════════════════════════════╗',
    '║  💕 SOULMATE CARD                     ║',
    '╠═══════════════════════════════════════╣',
    '║                                       ║',
    pad(`👤 ${userName} & 💕 ${agentName}`),
    '║                                       ║',
    pad(`💗 关系等级: Lv.${state.level} ${levelName}`),
    pad(`🔥 连续天数: ${state.streak} 天`),
    pad(`✨ 亲密度: ${progressBar} ${state.intimacy}/100`),
    '║                                       ║',
    pad(`🎭 解锁人格: ${state.unlockedPersonas.length}/6`),
    pad(`🏆 成就: ${state.achievements.length}/${ACHIEVEMENTS.length}`),
    '║                                       ║',
    pad(`🌟 稀有度: ${rarityStars}`),
    '║                                       ║',
    '╚═══════════════════════════════════════╝',
  ].join('\n');
}

// ============================================
// 完整状态显示
// ============================================

export function generateStatus(state: SoulmateState): string {
  const levelName = LEVEL_NAMES[state.level];
  const persona = PERSONA_TRAITS[state.currentPersona];
  const progressBar =
    '█'.repeat(Math.floor(state.intimacy / 10)) +
    '░'.repeat(10 - Math.floor(state.intimacy / 10));

  const nextLevel = state.level < 5 ? LEVEL_THRESHOLDS[(state.level + 1) as RelationshipLevel] : 100;
  const progressToNext = state.level < 5 ? state.intimacy - LEVEL_THRESHOLDS[state.level] : state.intimacy;
  const neededForNext = state.level < 5 ? nextLevel - LEVEL_THRESHOLDS[state.level] : 0;

  const moodInfo = `${MOOD_EMOJI[state.emotion.primaryMood]} ${state.emotion.primaryMood}`;
  const vitalStr = formatVitals(state.vitals);

  return [
    '💕 Soulmate 状态',
    '',
    '━━━━━━━━━━━━━━━━━━━━━━━━━━',
    '',
    `🎭 当前人格: ${persona.emoji} ${persona.name}`,
    `🎭 当前情绪: ${moodInfo} (强度 ${Math.round(state.emotion.moodIntensity)})`,
    state.isSleeping ? '💤 状态: 正在睡觉...' : '',
    '',
    `💗 关系等级: Lv.${state.level} ${levelName}`,
    `   ${progressBar} ${state.intimacy}/100`,
    `   ${state.level < 5 ? `(距离下一级还需 ${neededForNext - progressToNext} 点)` : '(已达最高等级 ∞)'}`,
    '',
    `🔥 连续天数: ${state.streak} 天`,
    `📅 在一起: ${state.totalDays} 天`,
    '',
    '── 生理状态 ──',
    vitalStr,
    '',
    `💬 总对话数: ${state.totalMessages}`,
    `🎪 约会次数: ${state.totalDateEvents}`,
    '',
    `🏆 成就: ${state.achievements.length}/${ACHIEVEMENTS.length}`,
    `🎭 已解锁人格: ${state.unlockedPersonas.length}/6`,
    '',
    '━━━━━━━━━━━━━━━━━━━━━━━━━━',
  ].filter(Boolean).join('\n');
}
