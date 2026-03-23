/**
 * 📡 消息总线 (MessageBus)
 *
 * 统一的消息收发接口。
 * 所有模块（意识引擎、对话系统、场景系统）通过这个总线通信。
 * 使用 EventEmitter 模式。
 */

import { EventEmitter } from 'events';
import type { SoulmateMessage, MessageHandler } from './types';

// ============================================
// 消息总线
// ============================================

export class MessageBus extends EventEmitter {
  private messageLog: SoulmateMessage[] = [];
  private maxLogSize = 200;

  constructor() {
    super();
    // 内部监听所有消息用于记录
    this.on('message', (msg: SoulmateMessage) => {
      this.messageLog.push(msg);
      if (this.messageLog.length > this.maxLogSize) {
        this.messageLog = this.messageLog.slice(-this.maxLogSize);
      }
    });
  }

  /** 发送主动消息（系统产生的） */
  sendOutgoing(content: string, metadata?: SoulmateMessage['metadata']): void {
    const msg: SoulmateMessage = {
      id: `out_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      direction: 'outgoing',
      content,
      timestamp: Date.now(),
      metadata,
    };
    this.emit('message', msg);
  }

  /** 接收用户消息 */
  receiveIncoming(content: string, metadata?: SoulmateMessage['metadata']): void {
    const msg: SoulmateMessage = {
      id: `in_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      direction: 'incoming',
      content,
      timestamp: Date.now(),
      metadata,
    };
    this.emit('message', msg);
    this.emit('user_message', msg);
  }

  /** 发送系统通知 */
  sendSystem(content: string): void {
    const msg: SoulmateMessage = {
      id: `sys_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      direction: 'system',
      content,
      timestamp: Date.now(),
      metadata: { trigger: 'system' },
    };
    this.emit('message', msg);
  }

  /** 注册消息处理器 */
  onMessage(handler: MessageHandler): void {
    this.on('message', handler);
  }

  /** 注册用户消息处理器 */
  onUserMessage(handler: MessageHandler): void {
    this.on('user_message', handler);
  }

  /** 获取消息历史 */
  getHistory(limit?: number): SoulmateMessage[] {
    if (limit) {
      return this.messageLog.slice(-limit);
    }
    return [...this.messageLog];
  }

  /** 获取最后一条特定方向的消息 */
  getLastMessage(direction?: SoulmateMessage['direction']): SoulmateMessage | undefined {
    if (!direction) {
      return this.messageLog[this.messageLog.length - 1];
    }
    for (let i = this.messageLog.length - 1; i >= 0; i--) {
      if (this.messageLog[i].direction === direction) {
        return this.messageLog[i];
      }
    }
    return undefined;
  }
}
