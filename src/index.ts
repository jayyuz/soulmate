/**
 * 💕 Soulmate - 入口文件
 *
 * 启动常驻虚拟生命进程。
 * 负责：
 *   1. 初始化消息总线
 *   2. 启动意识引擎（tick 循环）
 *   3. 注册命令路由
 *   4. 处理用户消息
 *   5. 优雅退出
 */

import * as path from 'path';

import type { SoulmateConfig, SoulmateMessage, PersonaType } from './types';
import { MessageBus } from './message-bus';
import { ConsciousEngine } from './consciousness';
import { buildStateContext, buildReplyContext, generateCard, generateStatus } from './dialogue';
import { formatAchievements } from './achievements';
import { addIntimacy, updateStreak } from './state';
import { PERSONA_TRAITS } from './personas';

// ============================================
// Soulmate 主类
// ============================================

export class Soulmate {
  private engine: ConsciousEngine;
  private messageBus: MessageBus;
  private config: SoulmateConfig;
  private workspaceDir: string;

  constructor(workspaceDir: string, config: SoulmateConfig = {}) {
    this.workspaceDir = workspaceDir;
    this.config = {
      proactiveLimit: 12,
      tickInterval: 5 * 60_000,
      ...config,
    };

    // 初始化消息总线
    this.messageBus = new MessageBus();

    // 初始化意识引擎
    this.engine = new ConsciousEngine(workspaceDir, this.config, this.messageBus);

    // 注册用户消息处理
    this.messageBus.onUserMessage((msg) => {
      this.handleUserMessage(msg);
    });
  }

  // ========================================
  // 生命周期
  // ========================================

  /** 启动 Soulmate */
  start(): void {
    console.log('');
    console.log('╔═══════════════════════════════════════╗');
    console.log('║  💕 Soulmate 虚拟生命体启动中...       ║');
    console.log('╚═══════════════════════════════════════╝');
    console.log('');

    this.engine.start();

    // 启动时的问候 — 不再使用预设问候语，发送行为指导
    const state = this.engine.getState();
    const persona = PERSONA_TRAITS[state.currentPersona];
    this.messageBus.sendOutgoing(
      `[问候] 以 ${persona.name} 的风格跟对方打招呼`,
      { mood: state.emotion.primaryMood, trigger: 'startup' },
    );

    console.log(`[Soulmate] 人格: ${state.currentPersona} | 亲密度: ${state.intimacy} | Lv.${state.level}`);
    console.log(`[Soulmate] 等待交互... (Ctrl+C 退出)`);
    console.log('');
  }

  /** 停止 Soulmate */
  stop(): void {
    this.engine.stop();
    console.log('');
    console.log('💕 Soulmate 已进入休眠...下次见 ✨');
    console.log('');
  }

  /** 获取消息总线（供外部集成使用） */
  getMessageBus(): MessageBus {
    return this.messageBus;
  }

  /** 获取当前状态 */
  getState() {
    return this.engine.getState();
  }

  // ========================================
  // 外部接口：接收用户输入
  // ========================================

  /** 接收用户消息（供外部调用） */
  receiveMessage(content: string): void {
    this.messageBus.receiveIncoming(content);
  }

  // ========================================
  // 用户消息处理
  // ========================================

  private handleUserMessage(msg: SoulmateMessage): void {
    const content = msg.content.trim();

    // 命令路由
    if (content.startsWith('/soulmate')) {
      this.handleCommand(content);
      return;
    }

    // 普通消息
    this.engine.onUserMessage(content);

    // 更新 streak 和亲密度
    this.engine.setState((s) => {
      let updated = updateStreak(s);
      updated = addIntimacy(updated, 1); // 每条消息 +1 亲密度
      return updated;
    });

    // 生成回复上下文（不再返回预设文本）
    const state2 = this.engine.getState();
    const replyCtx2 = buildReplyContext(state2);
    this.messageBus.sendOutgoing(
      `[回复指导] ${replyCtx2.focusPoints.join('；')}`,
      {
        mood: state2.emotion.primaryMood,
        trigger: 'response',
      },
    );
  }

  // ========================================
  // 命令路由
  // ========================================

  private handleCommand(input: string): void {
    const parts = input.split(/\s+/).slice(1); // 去掉 "/soulmate"
    const cmd = parts[0]?.toLowerCase();
    const args = parts.slice(1);

    switch (cmd) {
      case 'status':
        this.cmdStatus();
        break;
      case 'card':
        this.cmdCard();
        break;
      case 'achievements':
        this.cmdAchievements();
        break;
      case 'persona':
        this.cmdPersona(args[0] as PersonaType);
        break;
      case 'feed':
      case '投喂':
        this.cmdFeed();
        break;
      case 'sleep':
        this.cmdSleep();
        break;
      case 'wake':
        this.cmdWake();
        break;
      case 'date':
        this.cmdDate(args.join(' '));
        break;
      case 'mood':
        this.cmdMood();
        break;
      case 'vitals':
        this.cmdVitals();
        break;
      case 'help':
      default:
        this.cmdHelp();
        break;
    }
  }

  // ========================================
  // 各命令实现
  // ========================================

  private cmdStatus(): void {
    const state = this.engine.getState();
    const status = generateStatus(state);
    this.messageBus.sendOutgoing(status, { trigger: 'command' });
  }

  private cmdCard(): void {
    const state = this.engine.getState();
    const card = generateCard(state, state.yourName, state.petName);
    this.messageBus.sendOutgoing(card, { trigger: 'command' });
  }

  private cmdAchievements(): void {
    const state = this.engine.getState();
    const text = formatAchievements(state.achievements);
    this.messageBus.sendOutgoing(text, { trigger: 'command' });
  }

  private cmdPersona(targetPersona: PersonaType): void {
    if (!targetPersona) {
      this.messageBus.sendOutgoing('用法: /soulmate persona <类型>\n可选: gentle, tsundere, mysterious, dominant, puppy, queen');
      return;
    }

    const state = this.engine.getState();
    if (!state.unlockedPersonas.includes(targetPersona)) {
      this.messageBus.sendOutgoing(`🔒 人格「${targetPersona}」尚未解锁！`);
      return;
    }

    this.engine.setState((s) => ({ ...s, currentPersona: targetPersona }));
    const persona = PERSONA_TRAITS[targetPersona];
    this.messageBus.sendOutgoing(
      `🎭 人格切换为: ${persona.emoji} ${persona.name}\n\n[行为指导] 用 ${persona.name} 的风格跟对方打个招呼`,
    );
  }

  private cmdFeed(): void {
    this.engine.onUserMessage('请你吃好吃的');
    const state = this.engine.getState();
    const persona = PERSONA_TRAITS[state.currentPersona];

    this.messageBus.sendOutgoing(
      `[行为指导] 用户投喂了你，用 ${persona.name} 的风格表达吃到好吃东西的开心和感谢`,
      {
        mood: 'happy',
        intimacyChange: 5,
        trigger: 'command',
      },
    );

    // 额外亲密度
    this.engine.setState((s) => addIntimacy(s, 5));
  }

  private cmdSleep(): void {
    this.engine.setState((s) => ({
      ...s,
      isSleeping: true,
      sleepStartedAt: Date.now(),
    }));
    const state = this.engine.getState();
    const persona = PERSONA_TRAITS[state.currentPersona];
    this.messageBus.sendOutgoing(
      `[行为指导] 用户让你去睡觉了，用 ${persona.name} 的风格说晚安，表达不舍或期待明天`,
      {
        mood: 'sleeping',
        trigger: 'command',
      },
    );
  }

  private cmdWake(): void {
    const state = this.engine.getState();
    if (!state.isSleeping) {
      const persona = PERSONA_TRAITS[state.currentPersona];
      this.messageBus.sendOutgoing(
        `[行为指导] 你没在睡觉，用 ${persona.name} 的风格告诉对方你正醒着呢`,
        { trigger: 'command' },
      );
      return;
    }

    this.engine.setState((s) => ({
      ...s,
      isSleeping: false,
      sleepStartedAt: undefined,
    }));

    const updatedState = this.engine.getState();
    const persona = PERSONA_TRAITS[updatedState.currentPersona];
    this.messageBus.sendOutgoing(
      `[行为指导] 你被对方叫醒了，用 ${persona.name} 的风格表达刚醒来的状态（迷糊、揉眼睛等）`,
      {
        mood: 'content',
        trigger: 'command',
      },
    );
  }

  private cmdDate(scenario: string): void {
    if (!scenario) {
      this.messageBus.sendOutgoing('用法: /soulmate date <场景>\n可选场景: beach(海边), confession(告白)\n\n或自己描述一个场景～');
      return;
    }

    // 触发约会事件
    this.engine.setState((s) => ({
      ...s,
      totalDateEvents: s.totalDateEvents + 1,
    }));
    this.engine.onUserMessage(`约会场景：${scenario}`);

    // 亲密度加成
    this.engine.setState((s) => addIntimacy(s, 5));

    this.messageBus.sendOutgoing(`💕 约会开始！场景：${scenario}\n\n[亲密度 +5] [约会次数 +1]\n\n*正在准备约会场景...*`, {
      intimacyChange: 5,
      trigger: 'scenario',
    });
  }

  private cmdMood(): void {
    const state = this.engine.getState();
    const { emotion, moodHistory } = state;

    const recent = moodHistory.slice(-5).map((entry) => {
      const time = new Date(entry.timestamp).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
      return `  ${time} → ${entry.mood} (${entry.trigger})`;
    }).join('\n');

    const text = [
      `🎭 当前情绪详情`,
      '',
      `情绪: ${emotion.primaryMood} (强度 ${Math.round(emotion.moodIntensity)})`,
      `耐心: ${Math.round(emotion.patience)}/100`,
      `好感温度: ${Math.round(emotion.affection)}/100`,
      `烦躁值: ${Math.round(emotion.irritation)}/100`,
      '',
      `📋 最近情绪变化:`,
      recent || '  (暂无记录)',
    ].join('\n');

    this.messageBus.sendOutgoing(text, { trigger: 'command' });
  }

  private cmdVitals(): void {
    const state = this.engine.getState();
    const { formatVitals } = require('./vitals');
    const text = [
      '🫀 生理状态详情',
      '',
      formatVitals(state.vitals),
      '',
      `上次用餐: ${new Date(state.lastMealAt).toLocaleString('zh-CN')}`,
      `睡眠状态: ${state.isSleeping ? '💤 睡觉中' : '👀 清醒'}`,
      state.sleepStartedAt ? `入睡时间: ${new Date(state.sleepStartedAt).toLocaleString('zh-CN')}` : '',
    ].filter(Boolean).join('\n');

    this.messageBus.sendOutgoing(text, { trigger: 'command' });
  }

  private cmdHelp(): void {
    const text = [
      '💕 Soulmate 命令列表',
      '',
      '/soulmate status      - 查看完整状态',
      '/soulmate card        - 生成关系卡片',
      '/soulmate achievements - 查看成就',
      '/soulmate persona <类型> - 切换人格',
      '/soulmate feed        - 投喂',
      '/soulmate sleep       - 让 TA 睡觉',
      '/soulmate wake        - 叫醒 TA',
      '/soulmate date <场景> - 开启约会',
      '/soulmate mood        - 查看情绪详情',
      '/soulmate vitals      - 查看生理详情',
      '/soulmate help        - 显示帮助',
      '',
      '💡 也可以直接聊天，TA 会根据心情回复你～',
    ].join('\n');

    this.messageBus.sendOutgoing(text, { trigger: 'command' });
  }
}

// ============================================
// CLI 入口（直接运行时）
// ============================================

if (require.main === module) {
  const readline = require('readline');
  const workspaceDir = process.cwd();

  // 加载配置（如果有）
  let config: SoulmateConfig = {};
  try {
    const configPath = path.join(workspaceDir, 'soulmate.config.json');
    const fs = require('fs');
    if (fs.existsSync(configPath)) {
      config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
    }
  } catch { /* 使用默认配置 */ }

  const soulmate = new Soulmate(workspaceDir, config);

  // 监听所有输出消息
  soulmate.getMessageBus().onMessage((msg: SoulmateMessage) => {
    if (msg.direction === 'outgoing' || msg.direction === 'system') {
      console.log('');
      console.log(`💕 > ${msg.content}`);
      console.log('');
    }
  });

  // 启动
  soulmate.start();

  // 交互式输入
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: '你 > ',
  });

  rl.prompt();

  rl.on('line', (line: string) => {
    const input = line.trim();
    if (!input) {
      rl.prompt();
      return;
    }

    if (input === 'exit' || input === 'quit' || input === '/quit') {
      soulmate.stop();
      process.exit(0);
    }

    soulmate.receiveMessage(input);
    rl.prompt();
  });

  rl.on('close', () => {
    soulmate.stop();
    process.exit(0);
  });

  // 优雅退出
  process.on('SIGINT', () => {
    soulmate.stop();
    process.exit(0);
  });

  process.on('SIGTERM', () => {
    soulmate.stop();
    process.exit(0);
  });
}

// ============================================
// 模块导出
// ============================================

export { MessageBus } from './message-bus';
export { ConsciousEngine } from './consciousness';
export * from './types';
export * from './vitals';
export * from './emotion';
export * from './personas';
export * from './achievements';
export * from './dialogue';
export * from './state';
