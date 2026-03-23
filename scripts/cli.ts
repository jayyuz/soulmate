#!/usr/bin/env npx tsx
/**
 * 💕 Soulmate CLI — OpenClaw 桥接脚本
 *
 * OpenClaw Agent 通过 shell 命令调用此脚本与 Soulmate 引擎交互。
 * 所有命令都是单次调用（fire-and-forget），不会启动常驻进程。
 *
 * 用法:
 *   npx tsx scripts/cli.ts <command> [args...]
 *
 * 命令:
 *   chat <message>        — 发送消息，获取模板回复 + 状态上下文
 *   status                — 获取完整关系状态
 *   card                  — 生成关系卡片
 *   context               — 获取 LLM system prompt 上下文（核心！）
 *   tick                  — 🔑 检查是否有主动消息（饿了/困了/寂寞了等）
 *   mood                  — 查看情绪详情
 *   vitals                — 查看生理详情
 *   rhythm                — 查看作息学习情况
 *   achievements          — 查看成就列表
 *   persona [type]        — 查看/切换人格
 *   feed                  — 投喂
 *   sleep                 — 让 TA 睡觉
 *   wake                  — 叫醒 TA
 *   date <scenario>       — 开启约会场景
 *   init [--petName=X]    — 初始化 Soulmate（首次使用）
 *   state-json            — 输出原始 JSON 状态（供程序解析）
 *   help                  — 显示帮助
 *
 * 环境变量:
 *   SOULMATE_DIR — Soulmate 工作目录（默认: 当前目录）
 *
 * 输出格式:
 *   所有输出为 JSON，结构:
 *   {
 *     "ok": true,
 *     "type": "chat" | "status" | ...,
 *     "display": "人类可读的文本",
 *     "context"?: "LLM system prompt 上下文（仅 chat/context 命令）",
 *     "data"?: { ... }  // 结构化数据
 *   }
 */

import * as path from 'path';
import * as fs from 'fs';

// 从 src 模块导入
import { loadState, saveState, updateStreak, addIntimacy, ensureTodayFlags } from '../src/state';
import { buildStateContext, buildReplyContext, generateCard, generateStatus } from '../src/dialogue';
import { formatAchievements } from '../src/achievements';
import { computeVitals, formatVitals, summarizeVitals, onMeal, onUserMessage as onUserMessageVitals, shouldAutoSleep, shouldWakeUp } from '../src/vitals';
import { deriveMood, updateEmotionDimensions, updateMoodIntensity, recordMoodChange, createDefaultEmotion, onUserMessageEmotion, onReturnAfterAbsence, onDisturbedSleep, onFedByUser, onGoodNightReceived, MOOD_EMOJI, generateMoodContext } from '../src/emotion';
import { PERSONA_TRAITS, checkAndUnlockPersonas, calculateLevel } from '../src/personas';
import { checkAchievements } from '../src/achievements';
import { decideProactiveAction } from '../src/consciousness';
import { generateProactiveIntent } from '../src/proactive';
import { predictNextCheck } from '../src/scheduler';
import { recordActivity, formatRhythm, getSleepSchedule, createDefaultRhythm } from '../src/sleep-rhythm';
import type { SoulmateState, PersonaType, Mood } from '../src/types';

// ============================================
// 工作目录
// ============================================

const workspaceDir = process.env.SOULMATE_DIR || process.cwd();

// ============================================
// 输出工具
// ============================================

interface CLIOutput {
  ok: boolean;
  type: string;
  display: string;
  context?: string;
  data?: Record<string, unknown>;
  error?: string;
}

function output(result: CLIOutput): void {
  console.log(JSON.stringify(result, null, 2));
}

function errorOutput(msg: string): void {
  output({ ok: false, type: 'error', display: msg, error: msg });
  process.exit(1);
}

// ============================================
// 状态刷新（每次 CLI 调用时执行）
// ============================================

function refreshState(state: SoulmateState): SoulmateState {
  const now = Date.now();

  // 确保日内标记
  state = ensureTodayFlags(state);

  // 计算生理变化
  state.vitals = computeVitals(
    state.vitals,
    state.lastVitalUpdate,
    now,
    state.isSleeping,
    state.lastInteraction,
  );
  state.lastVitalUpdate = now;

  // 更新情绪维度
  const minutesSinceLastChat = (now - state.lastInteraction) / 60_000;
  state.emotion = updateEmotionDimensions(
    state.emotion,
    state.vitals,
    minutesSinceLastChat,
    state.currentPersona,
  );

  // 推算情绪
  const newMood = deriveMood(state.vitals, state.emotion, state.isSleeping);
  const oldMood = state.emotion.primaryMood;
  state.emotion.moodIntensity = updateMoodIntensity(oldMood, newMood, state.emotion.moodIntensity);
  if (newMood !== oldMood) {
    state.emotion.primaryMood = newMood;
    state.moodHistory = recordMoodChange(state.moodHistory, newMood, 'cli_refresh');
  }

  // 自动睡眠/醒来
  if (state.isSleeping) {
    if (shouldWakeUp(state.vitals)) {
      state.isSleeping = false;
      state.sleepStartedAt = undefined;
      state.emotion.primaryMood = 'content';
      state.moodHistory = recordMoodChange(state.moodHistory, 'content', 'natural_wakeup');
    }
  } else {
    if (shouldAutoSleep(state.vitals)) {
      state.isSleeping = true;
      state.sleepStartedAt = Date.now();
      state.emotion.primaryMood = 'sleeping';
      state.moodHistory = recordMoodChange(state.moodHistory, 'sleeping', 'auto_sleep_exhausted');
    }
  }

  // 检查成就和人格解锁
  const { state: updatedState } = checkAchievements(state);
  state = checkAndUnlockPersonas(updatedState);

  return state;
}

// ============================================
// 命令实现
// ============================================

function cmdChat(state: SoulmateState, message: string): CLIOutput {
  const now = Date.now();
  const minutesSinceLastChat = (now - state.lastInteraction) / 60_000;

  // 更新交互时间和消息数
  state.lastInteraction = now;
  state.totalMessages++;

  // 被吵醒处理
  if (state.isSleeping) {
    state.isSleeping = false;
    state.sleepStartedAt = undefined;
    state.emotion = onDisturbedSleep(state.emotion);
    state.moodHistory = recordMoodChange(state.moodHistory, 'irritated', 'disturbed_sleep');
  }

  // 情绪响应
  if (minutesSinceLastChat > 120) {
    state.emotion = onReturnAfterAbsence(state.emotion, minutesSinceLastChat);
  } else {
    state.emotion = onUserMessageEmotion(state.emotion);
  }

  // 生理响应
  state.vitals = onUserMessageVitals(state.vitals);

  // 处理特殊内容
  const lower = message.toLowerCase();
  const feedKeywords = ['请你吃', '给你买', '吃饭了', '投喂', '喂你', '吃东西', '带你吃', '请吃'];
  if (feedKeywords.some((k) => lower.includes(k))) {
    state.vitals = onMeal(state.vitals);
    state.emotion = onFedByUser(state.emotion);
    state.lastMealAt = Date.now();
    state.todayFlags.mealsHad++;
  }

  const goodnightKeywords = ['晚安', '睡吧', '早点睡', 'good night', '去睡觉'];
  if (goodnightKeywords.some((k) => lower.includes(k))) {
    state.emotion = onGoodNightReceived(state.emotion);
  }

  // 更新 streak 和亲密度
  state = updateStreak(state);
  state = addIntimacy(state, 1);

  // 🌙 自动学习用户作息 — 每次聊天都记录时间
  state.sleepRhythm = recordActivity(state.sleepRhythm ?? createDefaultRhythm());

  // 重算情绪
  const newMood = deriveMood(state.vitals, state.emotion, state.isSleeping);
  if (newMood !== state.emotion.primaryMood) {
    state.emotion.primaryMood = newMood;
    state.moodHistory = recordMoodChange(state.moodHistory, newMood, 'user_message');
  }

  // 检查成就
  const { state: updatedState, newAchievements } = checkAchievements(state);
  state = checkAndUnlockPersonas(updatedState);

  // 保存状态
  saveState(workspaceDir, state);

  // 🔑 生成回复上下文 — 不再返回预设文本，让 Agent 自己生成
  const replyCtx = buildReplyContext(state);
  const context = replyCtx.systemContext;

  // 🔑 预测下一次主动触发时间
  const schedule = predictNextCheck(state);

  const achievementNotices = newAchievements.map(
    (a) => `🏆 解锁成就: ${a.icon} ${a.name} — ${a.description}`
  );

  return {
    ok: true,
    type: 'chat',
    display: achievementNotices.length ? achievementNotices.join('\n') : '',
    context,
    data: {
      // 🔑 回复指导（替代 templateReply）
      replyGuidance: {
        mood: replyCtx.mood,
        persona: replyCtx.persona,
        isSleeping: replyCtx.isSleeping,
        focusPoints: replyCtx.focusPoints,
        personaDescription: replyCtx.personaDescription,
        speakingStyle: replyCtx.speakingStyle,
      },
      mood: state.emotion.primaryMood,
      moodIntensity: Math.round(state.emotion.moodIntensity),
      intimacy: state.intimacy,
      level: state.level,
      persona: state.currentPersona,
      isSleeping: state.isSleeping,
      newAchievements: newAchievements.map((a) => a.id),
      userMessage: message,
      // 🔑 预测式调度
      schedule: {
        nextCheckAt: schedule.nextCheckAt,
        nextCheckISO: schedule.nextCheckAt ? new Date(schedule.nextCheckAt).toISOString() : null,
        minutesUntilNext: schedule.minutesUntilNext,
        nextEventHint: schedule.nextEventHint,
        humanReadable: schedule.humanReadable,
      },
    },
  };
}

function cmdContext(state: SoulmateState): CLIOutput {
  const context = buildStateContext(state);
  return {
    ok: true,
    type: 'context',
    display: context,
    context,
    data: {
      persona: state.currentPersona,
      personaName: PERSONA_TRAITS[state.currentPersona].name,
      mood: state.emotion.primaryMood,
      moodIntensity: Math.round(state.emotion.moodIntensity),
      intimacy: state.intimacy,
      level: state.level,
      isSleeping: state.isSleeping,
      vitals: {
        hunger: Math.round(state.vitals.hunger),
        energy: Math.round(state.vitals.energy),
        boredom: Math.round(state.vitals.boredom),
        loneliness: Math.round(state.vitals.loneliness),
      },
    },
  };
}

function cmdStatus(state: SoulmateState): CLIOutput {
  const display = generateStatus(state);
  return {
    ok: true,
    type: 'status',
    display,
    data: {
      level: state.level,
      intimacy: state.intimacy,
      streak: state.streak,
      totalDays: state.totalDays,
      persona: state.currentPersona,
      mood: state.emotion.primaryMood,
      totalMessages: state.totalMessages,
      totalDateEvents: state.totalDateEvents,
      achievements: state.achievements.length,
      unlockedPersonas: state.unlockedPersonas.length,
    },
  };
}

function cmdCard(state: SoulmateState): CLIOutput {
  const display = generateCard(state, state.yourName, state.petName);
  return { ok: true, type: 'card', display };
}

function cmdMood(state: SoulmateState): CLIOutput {
  const { emotion, moodHistory } = state;
  const recent = moodHistory.slice(-5).map((entry) => {
    const time = new Date(entry.timestamp).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    return `  ${time} → ${entry.mood} (${entry.trigger})`;
  }).join('\n');

  const display = [
    `🎭 当前情绪详情`,
    '',
    `情绪: ${MOOD_EMOJI[emotion.primaryMood]} ${emotion.primaryMood} (强度 ${Math.round(emotion.moodIntensity)})`,
    `耐心: ${Math.round(emotion.patience)}/100`,
    `好感温度: ${Math.round(emotion.affection)}/100`,
    `烦躁值: ${Math.round(emotion.irritation)}/100`,
    '',
    `📋 最近情绪变化:`,
    recent || '  (暂无记录)',
  ].join('\n');

  return {
    ok: true,
    type: 'mood',
    display,
    data: {
      primaryMood: emotion.primaryMood,
      moodIntensity: Math.round(emotion.moodIntensity),
      patience: Math.round(emotion.patience),
      affection: Math.round(emotion.affection),
      irritation: Math.round(emotion.irritation),
    },
  };
}

function cmdVitals(state: SoulmateState): CLIOutput {
  const display = [
    '🫀 生理状态详情',
    '',
    formatVitals(state.vitals),
    '',
    `上次用餐: ${new Date(state.lastMealAt).toLocaleString('zh-CN')}`,
    `睡眠状态: ${state.isSleeping ? '💤 睡觉中' : '👀 清醒'}`,
    state.sleepStartedAt ? `入睡时间: ${new Date(state.sleepStartedAt).toLocaleString('zh-CN')}` : '',
  ].filter(Boolean).join('\n');

  return {
    ok: true,
    type: 'vitals',
    display,
    data: {
      hunger: Math.round(state.vitals.hunger),
      energy: Math.round(state.vitals.energy),
      boredom: Math.round(state.vitals.boredom),
      loneliness: Math.round(state.vitals.loneliness),
      isSleeping: state.isSleeping,
    },
  };
}

function cmdRhythm(state: SoulmateState): CLIOutput {
  const rhythm = state.sleepRhythm ?? createDefaultRhythm();
  const schedule = getSleepSchedule(rhythm);
  const display = formatRhythm(rhythm);

  return {
    ok: true,
    type: 'rhythm',
    display,
    data: {
      totalSamples: rhythm.totalSamples,
      confidence: Math.round(schedule.confidence * 100),
      bedtime: schedule.bedtime,
      wakeTime: schedule.wakeTime,
      morningWindow: schedule.morningWindow,
      nightWindow: schedule.nightWindow,
      activeHours: schedule.activeHours,
    },
  };
}

function cmdAchievements(state: SoulmateState): CLIOutput {
  const display = formatAchievements(state.achievements);
  return {
    ok: true,
    type: 'achievements',
    display,
    data: {
      unlocked: state.achievements,
      total: state.achievements.length,
    },
  };
}

function cmdPersona(state: SoulmateState, targetPersona?: string): CLIOutput {
  if (!targetPersona) {
    // 显示当前人格信息
    const current = PERSONA_TRAITS[state.currentPersona];
    const lines = [
      `🎭 当前人格: ${current.emoji} ${current.name} (${state.currentPersona})`,
      '',
      '已解锁:',
      ...state.unlockedPersonas.map((p) => `  ${PERSONA_TRAITS[p].emoji} ${PERSONA_TRAITS[p].name} (${p})`),
      '',
      '全部人格:',
      ...Object.entries(PERSONA_TRAITS).map(([key, val]) => {
        const unlocked = state.unlockedPersonas.includes(key as PersonaType);
        return `  ${unlocked ? '✅' : '🔒'} ${val.emoji} ${val.name} (${key})`;
      }),
    ];
    return {
      ok: true,
      type: 'persona',
      display: lines.join('\n'),
      data: {
        current: state.currentPersona,
        unlocked: state.unlockedPersonas,
      },
    };
  }

  // 切换人格
  const persona = targetPersona as PersonaType;
  if (!PERSONA_TRAITS[persona]) {
    return {
      ok: false,
      type: 'persona',
      display: `未知人格类型: ${targetPersona}\n可选: gentle, tsundere, mysterious, dominant, puppy, queen`,
      error: `Unknown persona: ${targetPersona}`,
    };
  }

  if (!state.unlockedPersonas.includes(persona)) {
    return {
      ok: false,
      type: 'persona',
      display: `🔒 人格「${PERSONA_TRAITS[persona].name}」尚未解锁！`,
      error: `Persona locked: ${persona}`,
    };
  }

  state.currentPersona = persona;
  saveState(workspaceDir, state);

  const context = buildStateContext(state);

  return {
    ok: true,
    type: 'persona',
    display: `🎭 人格切换为: ${PERSONA_TRAITS[persona].emoji} ${PERSONA_TRAITS[persona].name}`,
    context,
    data: {
      current: persona,
      actionGuidance: `人格已切换到 ${PERSONA_TRAITS[persona].name}，用这个新人格的风格跟对方打个招呼。`,
      personaDescription: PERSONA_TRAITS[persona].description,
      speakingStyle: PERSONA_TRAITS[persona].speakingStyle,
    },
  };
}

function cmdFeed(state: SoulmateState): CLIOutput {
  state.vitals = onMeal(state.vitals);
  state.emotion = onFedByUser(state.emotion);
  state.lastMealAt = Date.now();
  state.todayFlags.mealsHad++;
  state = addIntimacy(state, 5);
  saveState(workspaceDir, state);

  const context = buildStateContext(state);

  return {
    ok: true,
    type: 'feed',
    display: '[亲密度 +5] [饥饿度 ↓↓]',
    context,
    data: {
      intimacyChange: 5,
      hunger: Math.round(state.vitals.hunger),
      actionGuidance: '用户投喂了你，你刚吃到好吃的东西，要用当前人格的风格表达开心和感谢。',
      persona: state.currentPersona,
      mood: state.emotion.primaryMood,
    },
  };
}

function cmdSleep(state: SoulmateState): CLIOutput {
  state.isSleeping = true;
  state.sleepStartedAt = Date.now();
  saveState(workspaceDir, state);

  const context = buildStateContext(state);

  return {
    ok: true,
    type: 'sleep',
    display: '💤 TA 去睡觉了',
    context,
    data: {
      actionGuidance: '用户让你去睡觉了，你要用当前人格的风格说晚安，表达不舍或期待明天，然后进入睡眠。',
      persona: state.currentPersona,
      mood: 'sleeping',
    },
  };
}

function cmdWake(state: SoulmateState): CLIOutput {
  if (!state.isSleeping) {
    return {
      ok: true,
      type: 'wake',
      display: '',
      data: {
        wasSleeping: false,
        actionGuidance: '你没在睡觉，用当前人格的风格告诉对方你正醒着呢。',
        persona: state.currentPersona,
      },
    };
  }

  state.isSleeping = false;
  state.sleepStartedAt = undefined;
  saveState(workspaceDir, state);

  const context = buildStateContext(state);

  return {
    ok: true,
    type: 'wake',
    display: '☀️ TA 被叫醒了',
    context,
    data: {
      wasSleeping: true,
      actionGuidance: '你被对方叫醒了，刚从睡梦中醒来，用当前人格的风格表达刚醒来的状态（迷糊、揉眼睛等）。',
      persona: state.currentPersona,
      mood: state.emotion.primaryMood,
    },
  };
}

function cmdDate(state: SoulmateState, scenario: string): CLIOutput {
  if (!scenario) {
    return {
      ok: false,
      type: 'date',
      display: '用法: date <场景>\n可选场景: beach(海边), confession(告白)\n\n或自己描述一个场景～',
      error: 'Missing scenario',
    };
  }

  // 尝试加载场景文件
  let scenarioContent = '';
  const scenarioFile = path.join(workspaceDir, 'scenarios', `${scenario}.md`);
  if (fs.existsSync(scenarioFile)) {
    scenarioContent = fs.readFileSync(scenarioFile, 'utf-8');
  }

  state.totalDateEvents++;
  state = addIntimacy(state, 5);
  saveState(workspaceDir, state);

  const context = buildStateContext(state);

  return {
    ok: true,
    type: 'date',
    display: `💕 约会开始！场景：${scenario}\n\n[亲密度 +5] [约会次数 +1]`,
    context: scenarioContent
      ? `${context}\n\n## 约会场景\n\n${scenarioContent}`
      : `${context}\n\n## 约会场景\n\n用户想进行的约会场景: ${scenario}\n请根据当前人格和情绪状态，创造性地演绎这个约会场景。`,
    data: {
      scenario,
      hasScenarioFile: !!scenarioContent,
      intimacyChange: 5,
      totalDateEvents: state.totalDateEvents,
    },
  };
}

// ============================================
// 🔑 tick — 主动行为触发（OpenClaw Agent 轮询用）
// ============================================

function cmdTick(state: SoulmateState): CLIOutput {
  // 运行决策引擎
  const action = decideProactiveAction(state);

  if (!action) {
    // 没有主动行为需要触发 — 预测下一次触发时间
    const schedule = predictNextCheck(state);
    return {
      ok: true,
      type: 'tick',
      display: '',
      data: {
        hasAction: false,
        mood: state.emotion.primaryMood,
        isSleeping: state.isSleeping,
        vitals: {
          hunger: Math.round(state.vitals.hunger),
          energy: Math.round(state.vitals.energy),
          boredom: Math.round(state.vitals.boredom),
          loneliness: Math.round(state.vitals.loneliness),
        },
        // 🔑 预测式调度：告诉 Agent 下一次何时再来
        schedule: {
          nextCheckAt: schedule.nextCheckAt,
          nextCheckISO: schedule.nextCheckAt ? new Date(schedule.nextCheckAt).toISOString() : null,
          minutesUntilNext: schedule.minutesUntilNext,
          nextEventHint: schedule.nextEventHint,
          humanReadable: schedule.humanReadable,
        },
      },
    };
  }

  // 有主动行为！生成意图描述（不再是固定文本）
  const intent = generateProactiveIntent(
    action,
    state.currentPersona,
    state.vitals,
    state.petName,
  );

  // 更新日内标记
  const flags = { ...state.todayFlags };
  flags.proactiveCount++;

  switch (action.type) {
    case 'good_morning':
    case 'wake_up_stretch':
      flags.saidMorning = true;
      break;
    case 'good_night':
      flags.saidNight = true;
      break;
    case 'complain_hungry':
    case 'ask_for_meal':
      flags.complainedHungry++;
      break;
  }

  state.todayFlags = flags;

  // 保存状态（标记已消费此主动行为）
  saveState(workspaceDir, state);

  // 生成 LLM 上下文
  const context = buildStateContext(state);

  // 预测下一次触发时间（消费完这次之后的下一次）
  const schedule = predictNextCheck(state);

  return {
    ok: true,
    type: 'tick',
    display: `[${intent.actionType}] ${intent.intent}`,
    context,
    data: {
      hasAction: true,
      actionType: action.type,
      urgency: 'urgency' in action ? action.urgency : undefined,
      // 🔑 主动行为意图描述（替代固定文本 message）
      intent: {
        actionType: intent.actionType,
        description: intent.intent,
        urgencyDesc: intent.urgencyDesc,
        emotionalTone: intent.emotionalTone,
        hints: intent.hints,
      },
      mood: state.emotion.primaryMood,
      persona: state.currentPersona,
      isSleeping: state.isSleeping,
      vitals: {
        hunger: Math.round(state.vitals.hunger),
        energy: Math.round(state.vitals.energy),
        boredom: Math.round(state.vitals.boredom),
        loneliness: Math.round(state.vitals.loneliness),
      },
      // 🔑 预测式调度：告诉 Agent 发完这条消息后，下一次何时再来
      schedule: {
        nextCheckAt: schedule.nextCheckAt,
        nextCheckISO: schedule.nextCheckAt ? new Date(schedule.nextCheckAt).toISOString() : null,
        minutesUntilNext: schedule.minutesUntilNext,
        nextEventHint: schedule.nextEventHint,
        humanReadable: schedule.humanReadable,
      },
    },
  };
}

function cmdStateJson(state: SoulmateState): CLIOutput {
  return {
    ok: true,
    type: 'state-json',
    display: JSON.stringify(state),
    data: state as unknown as Record<string, unknown>,
  };
}

function cmdHelp(): CLIOutput {
  const text = [
    '💕 Soulmate CLI — OpenClaw 桥接脚本',
    '',
    '用法: npx tsx scripts/cli.ts <command> [args...]',
    '',
    '命令:',
    '  chat <message>     发送消息，获取回复 + LLM 上下文',
    '  context            获取当前 LLM system prompt 上下文',
    '  tick               🔑 检查是否有主动消息需要发送',
    '  status             查看完整关系状态',
    '  card               生成关系卡片',
    '  mood               查看情绪详情',
    '  vitals             查看生理详情',
    '  rhythm             查看作息学习情况',
    '  achievements       查看成就列表',
    '  persona [type]     查看/切换人格',
    '  feed               投喂',
    '  sleep              让 TA 睡觉',
    '  wake               叫醒 TA',
    '  date <scenario>    开启约会场景',
    '  state-json         输出原始 JSON 状态',
    '  help               显示帮助',
    '',
    '所有输出为 JSON 格式，包含 display（人类可读）和 context（LLM 用）字段。',
    '',
    '环境变量:',
    '  SOULMATE_DIR — 工作目录（默认: 当前目录）',
  ].join('\n');

  return { ok: true, type: 'help', display: text };
}

// ============================================
// 主入口
// ============================================

function main(): void {
  const args = process.argv.slice(2);
  const cmd = args[0]?.toLowerCase();

  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    output(cmdHelp());
    return;
  }

  // 加载并刷新状态
  let state = loadState(workspaceDir);
  state = refreshState(state);

  switch (cmd) {
    case 'chat': {
      const message = args.slice(1).join(' ');
      if (!message) {
        errorOutput('缺少消息内容。用法: chat <message>');
      }
      output(cmdChat(state, message));
      break;
    }
    case 'context':
      output(cmdContext(state));
      break;
    case 'status':
      output(cmdStatus(state));
      break;
    case 'card':
      output(cmdCard(state));
      break;
    case 'mood':
      output(cmdMood(state));
      break;
    case 'vitals':
      output(cmdVitals(state));
      break;
    case 'rhythm':
      output(cmdRhythm(state));
      break;
    case 'achievements':
      output(cmdAchievements(state));
      break;
    case 'persona':
      output(cmdPersona(state, args[1]));
      break;
    case 'feed':
    case '投喂':
      output(cmdFeed(state));
      break;
    case 'sleep':
      output(cmdSleep(state));
      break;
    case 'wake':
      output(cmdWake(state));
      break;
    case 'date': {
      const scenario = args.slice(1).join(' ');
      output(cmdDate(state, scenario));
      break;
    }
    case 'state-json':
      output(cmdStateJson(state));
      break;
    case 'tick':
      output(cmdTick(state));
      break;
    default:
      errorOutput(`未知命令: ${cmd}\n使用 'help' 查看所有可用命令。`);
  }
}

main();
