/**
 * 🦞 OpenClaw 适配器 (openclaw-adapter.ts)
 *
 * 提供 OpenClaw Agent 与 Soulmate 引擎之间的标准化集成接口。
 * 
 * 两种使用模式:
 * 
 * 1. **Pipe 模式** — Agent 通过 stdin 发送 JSON 请求，stdout 接收 JSON 响应
 *    echo '{"action":"chat","message":"你好"}' | npx tsx src/openclaw-adapter.ts
 *
 * 2. **模块模式** — 其他 TypeScript 代码直接 import 使用
 *    import { OpenClawAdapter } from './openclaw-adapter';
 *    const adapter = new OpenClawAdapter('/path/to/workspace');
 *    const result = adapter.handleRequest({ action: 'chat', message: '你好' });
 */

import * as path from 'path';
import * as fs from 'fs';
import * as readline from 'readline';

import { loadState, saveState, updateStreak, addIntimacy, ensureTodayFlags } from './state';
import { buildStateContext, buildReplyContext, generateCard, generateStatus } from './dialogue';
import { formatAchievements, checkAchievements } from './achievements';
import { computeVitals, formatVitals, summarizeVitals, onMeal, onUserMessage as onUserMessageVitals, shouldAutoSleep, shouldWakeUp } from './vitals';
import {
  deriveMood, updateEmotionDimensions, updateMoodIntensity, recordMoodChange,
  onUserMessageEmotion, onReturnAfterAbsence, onDisturbedSleep, onFedByUser,
  onGoodNightReceived, MOOD_EMOJI,
} from './emotion';
import { PERSONA_TRAITS, checkAndUnlockPersonas } from './personas';
import { decideProactiveAction } from './consciousness';
import { generateProactiveIntent } from './proactive';
import { predictNextCheck } from './scheduler';
import { recordActivity, formatRhythm, getSleepSchedule, createDefaultRhythm } from './sleep-rhythm';
import type { SoulmateState, PersonaType } from './types';

// ============================================
// 请求/响应类型
// ============================================

export interface OpenClawRequest {
  /** 请求动作 */
  action: 'chat' | 'context' | 'status' | 'card' | 'mood' | 'vitals' | 'rhythm'
    | 'achievements' | 'persona' | 'feed' | 'sleep' | 'wake' | 'date'
    | 'state' | 'soul-patch' | 'scenario' | 'tick';
  /** chat 动作的用户消息 */
  message?: string;
  /** persona 切换的目标人格 */
  persona?: string;
  /** date 动作的场景名 */
  scenario?: string;
  /** scenario 动作: 获取指定场景文件内容 */
  scenarioName?: string;
}

export interface OpenClawResponse {
  ok: boolean;
  action: string;
  /** 人类可读的展示文本 */
  display: string;
  /** LLM system prompt 上下文 — 最重要的字段！ */
  systemContext?: string;
  /** soul-patch 内容（人格补丁） */
  soulPatch?: string;
  /** 结构化数据 */
  data?: Record<string, unknown>;
  /** 错误信息 */
  error?: string;
}

// ============================================
// 适配器
// ============================================

export class OpenClawAdapter {
  private workspaceDir: string;

  constructor(workspaceDir: string) {
    this.workspaceDir = workspaceDir;
  }

  /** 处理来自 OpenClaw Agent 的请求 */
  handleRequest(req: OpenClawRequest): OpenClawResponse {
    try {
      let state = loadState(this.workspaceDir);
      state = this.refreshState(state);

      switch (req.action) {
        case 'chat':
          return this.chat(state, req.message || '');
        case 'context':
          return this.getContext(state);
        case 'status':
          return this.getStatus(state);
        case 'card':
          return this.getCard(state);
        case 'mood':
          return this.getMood(state);
        case 'vitals':
          return this.getVitals(state);
        case 'rhythm':
          return this.getRhythm(state);
        case 'achievements':
          return this.getAchievements(state);
        case 'persona':
          return this.switchPersona(state, req.persona);
        case 'feed':
          return this.feed(state);
        case 'sleep':
          return this.sleep(state);
        case 'wake':
          return this.wake(state);
        case 'date':
          return this.date(state, req.scenario || '');
        case 'state':
          return this.getState(state);
        case 'soul-patch':
          return this.getSoulPatch();
        case 'scenario':
          return this.getScenario(req.scenarioName || '');
        case 'tick':
          return this.tick(state);
        default:
          return { ok: false, action: req.action, display: `未知动作: ${req.action}`, error: `Unknown action` };
      }
    } catch (err: any) {
      return { ok: false, action: req.action, display: `错误: ${err.message}`, error: err.message };
    }
  }

  // ========================================
  // 状态刷新
  // ========================================

  private refreshState(state: SoulmateState): SoulmateState {
    const now = Date.now();
    state = ensureTodayFlags(state);
    state.vitals = computeVitals(state.vitals, state.lastVitalUpdate, now, state.isSleeping, state.lastInteraction);
    state.lastVitalUpdate = now;

    const minutesSinceLastChat = (now - state.lastInteraction) / 60_000;
    state.emotion = updateEmotionDimensions(state.emotion, state.vitals, minutesSinceLastChat, state.currentPersona);

    const newMood = deriveMood(state.vitals, state.emotion, state.isSleeping);
    const oldMood = state.emotion.primaryMood;
    state.emotion.moodIntensity = updateMoodIntensity(oldMood, newMood, state.emotion.moodIntensity);
    if (newMood !== oldMood) {
      state.emotion.primaryMood = newMood;
      state.moodHistory = recordMoodChange(state.moodHistory, newMood, 'adapter_refresh');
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

    const { state: updatedState } = checkAchievements(state);
    state = checkAndUnlockPersonas(updatedState);
    return state;
  }

  // ========================================
  // 核心: chat — 处理用户消息
  // ========================================

  private chat(state: SoulmateState, message: string): OpenClawResponse {
    if (!message) {
      return { ok: false, action: 'chat', display: '缺少消息内容', error: 'Missing message' };
    }

    const now = Date.now();
    const minutesSinceLastChat = (now - state.lastInteraction) / 60_000;

    state.lastInteraction = now;
    state.totalMessages++;

    // 被吵醒
    if (state.isSleeping) {
      state.isSleeping = false;
      state.sleepStartedAt = undefined;
      state.emotion = onDisturbedSleep(state.emotion);
      state.moodHistory = recordMoodChange(state.moodHistory, 'irritated', 'disturbed_sleep');
    }

    // 情绪
    if (minutesSinceLastChat > 120) {
      state.emotion = onReturnAfterAbsence(state.emotion, minutesSinceLastChat);
    } else {
      state.emotion = onUserMessageEmotion(state.emotion);
    }

    state.vitals = onUserMessageVitals(state.vitals);

    // 特殊内容检测
    const lower = message.toLowerCase();
    if (['请你吃', '给你买', '吃饭了', '投喂', '喂你', '吃东西', '带你吃', '请吃'].some((k) => lower.includes(k))) {
      state.vitals = onMeal(state.vitals);
      state.emotion = onFedByUser(state.emotion);
      state.lastMealAt = Date.now();
      state.todayFlags.mealsHad++;
    }
    if (['晚安', '睡吧', '早点睡', 'good night', '去睡觉'].some((k) => lower.includes(k))) {
      state.emotion = onGoodNightReceived(state.emotion);
    }

    state = updateStreak(state);
    state = addIntimacy(state, 1);

    // 🌙 自动学习用户作息
    state.sleepRhythm = recordActivity(state.sleepRhythm ?? createDefaultRhythm());

    const newMood = deriveMood(state.vitals, state.emotion, state.isSleeping);
    if (newMood !== state.emotion.primaryMood) {
      state.emotion.primaryMood = newMood;
      state.moodHistory = recordMoodChange(state.moodHistory, newMood, 'user_message');
    }

    const { state: updatedState, newAchievements } = checkAchievements(state);
    state = checkAndUnlockPersonas(updatedState);
    saveState(this.workspaceDir, state);

    // 🔑 生成回复上下文 — 不再返回预设文本，让 Agent 自己生成
    const replyCtx = buildReplyContext(state);
    const systemContext = replyCtx.systemContext;
    const schedule = predictNextCheck(state);

    const achievementNotices = newAchievements.map(
      (a) => `🏆 解锁成就: ${a.icon} ${a.name} — ${a.description}`
    );

    return {
      ok: true,
      action: 'chat',
      display: achievementNotices.length ? achievementNotices.join('\n') : '',
      systemContext,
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
        newAchievements: newAchievements.map((a) => ({ id: a.id, name: a.name, icon: a.icon })),
        userMessage: message,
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

  // ========================================
  // context — 获取 LLM system prompt
  // ========================================

  private getContext(state: SoulmateState): OpenClawResponse {
    const systemContext = buildStateContext(state);
    return {
      ok: true,
      action: 'context',
      display: systemContext,
      systemContext,
      data: {
        persona: state.currentPersona,
        mood: state.emotion.primaryMood,
        intimacy: state.intimacy,
        level: state.level,
      },
    };
  }

  // ========================================
  // soul-patch — 返回人格补丁
  // ========================================

  private getSoulPatch(): OpenClawResponse {
    const filePath = path.join(this.workspaceDir, 'soul-patch.md');
    if (!fs.existsSync(filePath)) {
      return { ok: false, action: 'soul-patch', display: 'soul-patch.md 不存在', error: 'File not found' };
    }
    const content = fs.readFileSync(filePath, 'utf-8');
    return {
      ok: true,
      action: 'soul-patch',
      display: content,
      soulPatch: content,
    };
  }

  // ========================================
  // scenario — 返回场景文件
  // ========================================

  private getScenario(name: string): OpenClawResponse {
    if (!name) {
      // 列出所有场景
      const scenarioDir = path.join(this.workspaceDir, 'scenarios');
      if (!fs.existsSync(scenarioDir)) {
        return { ok: true, action: 'scenario', display: '暂无约会场景', data: { scenarios: [] } };
      }
      const files = fs.readdirSync(scenarioDir).filter((f) => f.endsWith('.md') && f !== 'README.md');
      const names = files.map((f) => f.replace('.md', ''));
      return {
        ok: true,
        action: 'scenario',
        display: `可用场景: ${names.join(', ')}`,
        data: { scenarios: names },
      };
    }

    const filePath = path.join(this.workspaceDir, 'scenarios', `${name}.md`);
    if (!fs.existsSync(filePath)) {
      return { ok: false, action: 'scenario', display: `场景 "${name}" 不存在`, error: 'Scenario not found' };
    }
    const content = fs.readFileSync(filePath, 'utf-8');
    return {
      ok: true,
      action: 'scenario',
      display: content,
      data: { name, content },
    };
  }

  // ========================================
  // 其他命令
  // ========================================

  private getStatus(state: SoulmateState): OpenClawResponse {
    return { ok: true, action: 'status', display: generateStatus(state) };
  }

  private getCard(state: SoulmateState): OpenClawResponse {
    return { ok: true, action: 'card', display: generateCard(state, state.yourName, state.petName) };
  }

  private getMood(state: SoulmateState): OpenClawResponse {
    const { emotion } = state;
    const display = `${MOOD_EMOJI[emotion.primaryMood]} ${emotion.primaryMood} (强度 ${Math.round(emotion.moodIntensity)}) | 耐心 ${Math.round(emotion.patience)} | 好感 ${Math.round(emotion.affection)} | 烦躁 ${Math.round(emotion.irritation)}`;
    return { ok: true, action: 'mood', display, data: { ...emotion } };
  }

  private getVitals(state: SoulmateState): OpenClawResponse {
    return { ok: true, action: 'vitals', display: formatVitals(state.vitals), data: { ...state.vitals } };
  }

  private getRhythm(state: SoulmateState): OpenClawResponse {
    const rhythm = state.sleepRhythm ?? createDefaultRhythm();
    const schedule = getSleepSchedule(rhythm);
    return {
      ok: true,
      action: 'rhythm',
      display: formatRhythm(rhythm),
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

  private getAchievements(state: SoulmateState): OpenClawResponse {
    return { ok: true, action: 'achievements', display: formatAchievements(state.achievements) };
  }

  private switchPersona(state: SoulmateState, persona?: string): OpenClawResponse {
    if (!persona) {
      return { ok: true, action: 'persona', display: `当前人格: ${state.currentPersona}`, data: { current: state.currentPersona, unlocked: state.unlockedPersonas } };
    }
    if (!PERSONA_TRAITS[persona as PersonaType]) {
      return { ok: false, action: 'persona', display: `未知人格: ${persona}`, error: 'Unknown persona' };
    }
    if (!state.unlockedPersonas.includes(persona as PersonaType)) {
      return { ok: false, action: 'persona', display: `人格 "${persona}" 未解锁`, error: 'Persona locked' };
    }
    state.currentPersona = persona as PersonaType;
    saveState(this.workspaceDir, state);
    const systemContext = buildStateContext(state);
    return {
      ok: true,
      action: 'persona',
      display: `🎭 人格切换为: ${PERSONA_TRAITS[persona as PersonaType].emoji} ${PERSONA_TRAITS[persona as PersonaType].name}`,
      systemContext,
      data: {
        current: persona,
        actionGuidance: `人格已切换到 ${PERSONA_TRAITS[persona as PersonaType].name}，用这个新人格的风格跟对方打个招呼。`,
        personaDescription: PERSONA_TRAITS[persona as PersonaType].description,
        speakingStyle: PERSONA_TRAITS[persona as PersonaType].speakingStyle,
      },
    };
  }

  private feed(state: SoulmateState): OpenClawResponse {
    state.vitals = onMeal(state.vitals);
    state.emotion = onFedByUser(state.emotion);
    state.lastMealAt = Date.now();
    state.todayFlags.mealsHad++;
    state = addIntimacy(state, 5);
    saveState(this.workspaceDir, state);
    const systemContext = buildStateContext(state);
    return {
      ok: true,
      action: 'feed',
      display: '[亲密度 +5] [饥饿度 ↓↓]',
      systemContext,
      data: {
        intimacyChange: 5,
        hunger: Math.round(state.vitals.hunger),
        actionGuidance: '用户投喂了你，你刚吃到好吃的东西，要用当前人格的风格表达开心和感谢。',
        persona: state.currentPersona,
        mood: state.emotion.primaryMood,
      },
    };
  }

  private sleep(state: SoulmateState): OpenClawResponse {
    state.isSleeping = true;
    state.sleepStartedAt = Date.now();
    saveState(this.workspaceDir, state);
    const systemContext = buildStateContext(state);
    return {
      ok: true,
      action: 'sleep',
      display: '💤 TA 去睡觉了',
      systemContext,
      data: {
        actionGuidance: '用户让你去睡觉了，你要用当前人格的风格说晚安，表达不舍或期待明天，然后进入睡眠。',
        persona: state.currentPersona,
        mood: 'sleeping',
      },
    };
  }

  private wake(state: SoulmateState): OpenClawResponse {
    if (!state.isSleeping) {
      return {
        ok: true,
        action: 'wake',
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
    saveState(this.workspaceDir, state);
    const systemContext = buildStateContext(state);
    return {
      ok: true,
      action: 'wake',
      display: '☀️ TA 被叫醒了',
      systemContext,
      data: {
        wasSleeping: true,
        actionGuidance: '你被对方叫醒了，刚从睡梦中醒来，用当前人格的风格表达刚醒来的状态（迷糊、揉眼睛等）。',
        persona: state.currentPersona,
        mood: state.emotion.primaryMood,
      },
    };
  }

  private date(state: SoulmateState, scenario: string): OpenClawResponse {
    if (!scenario) {
      return { ok: false, action: 'date', display: '请指定约会场景', error: 'Missing scenario' };
    }
    state.totalDateEvents++;
    state = addIntimacy(state, 5);
    saveState(this.workspaceDir, state);

    const systemContext = buildStateContext(state);
    const scenarioFile = path.join(this.workspaceDir, 'scenarios', `${scenario}.md`);
    let scenarioContent = '';
    if (fs.existsSync(scenarioFile)) {
      scenarioContent = fs.readFileSync(scenarioFile, 'utf-8');
    }

    return {
      ok: true,
      action: 'date',
      display: `约会开始！场景: ${scenario} [亲密度 +5]`,
      systemContext: scenarioContent
        ? `${systemContext}\n\n## 约会场景\n\n${scenarioContent}`
        : `${systemContext}\n\n## 约会场景: ${scenario}\n\n请根据当前人格和情绪状态，创造性地演绎这个约会场景。`,
      data: { scenario, intimacyChange: 5 },
    };
  }

  private getState(state: SoulmateState): OpenClawResponse {
    return {
      ok: true,
      action: 'state',
      display: 'Raw state',
      data: state as unknown as Record<string, unknown>,
    };
  }

  // ========================================
  // 🔑 tick — 主动行为检测
  // ========================================

  private tick(state: SoulmateState): OpenClawResponse {
    const action = decideProactiveAction(state);

    if (!action) {
      const schedule = predictNextCheck(state);
      return {
        ok: true,
        action: 'tick',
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
    saveState(this.workspaceDir, state);

    const systemContext = buildStateContext(state);
    const schedule = predictNextCheck(state);

    return {
      ok: true,
      action: 'tick',
      display: `[${intent.actionType}] ${intent.intent}`,
      systemContext,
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
}

// ============================================
// Pipe 模式 — stdin/stdout
// ============================================

if (require.main === module) {
  const workspaceDir = process.env.SOULMATE_DIR || process.cwd();
  const adapter = new OpenClawAdapter(workspaceDir);

  // 检查是否有 stdin pipe 输入
  if (!process.stdin.isTTY) {
    // Pipe 模式: 从 stdin 读取 JSON 请求
    let input = '';
    process.stdin.setEncoding('utf-8');
    process.stdin.on('data', (chunk) => { input += chunk; });
    process.stdin.on('end', () => {
      try {
        const req: OpenClawRequest = JSON.parse(input.trim());
        const res = adapter.handleRequest(req);
        console.log(JSON.stringify(res, null, 2));
      } catch (err: any) {
        console.log(JSON.stringify({
          ok: false,
          action: 'parse_error',
          display: `JSON 解析错误: ${err.message}`,
          error: err.message,
        }));
        process.exit(1);
      }
    });
  } else {
    // 交互模式: 逐行读取 JSON
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'openclaw> ' });
    rl.prompt();
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed === 'exit' || trimmed === 'quit') {
        rl.close();
        return;
      }
      try {
        const req: OpenClawRequest = JSON.parse(trimmed);
        const res = adapter.handleRequest(req);
        console.log(JSON.stringify(res, null, 2));
      } catch (err: any) {
        console.log(JSON.stringify({ ok: false, action: 'parse_error', display: `解析错误: ${err.message}`, error: err.message }));
      }
      rl.prompt();
    });
    rl.on('close', () => process.exit(0));
  }
}
