/**
 * 🏆 成就系统 (Achievements)
 */

import type { Achievement, SoulmateState, RelationshipLevel } from './types';
import { LEVEL_NAMES, LEVEL_THRESHOLDS } from './personas';

// ============================================
// 成就定义
// ============================================

export const ACHIEVEMENTS: Achievement[] = [
  {
    id: 'first_meeting',
    name: '一见钟情',
    description: '首次对话超过 30 分钟',
    icon: '💫',
    rarity: 'common',
    condition: (state) => state.longestConversation >= 30,
  },
  {
    id: 'hot_love',
    name: '热恋期',
    description: '连续 7 天对话',
    icon: '🔥',
    rarity: 'rare',
    condition: (state) => state.streak >= 7,
  },
  {
    id: 'night_owl',
    name: '深夜的告白',
    description: '在凌晨 2-4 点进行对话',
    icon: '🌙',
    rarity: 'rare',
    condition: (state) => {
      const hour = new Date(state.lastInteraction).getHours();
      return hour >= 2 && hour <= 4;
    },
  },
  {
    id: 'telepathy',
    name: '心有灵犀',
    description: '约会事件达 10 次',
    icon: '💕',
    rarity: 'epic',
    condition: (state) => state.totalDateEvents >= 10,
  },
  {
    id: 'streak_30',
    name: '三十天的陪伴',
    description: '连续 30 天对话',
    icon: '📅',
    rarity: 'epic',
    condition: (state) => state.streak >= 30,
  },
  {
    id: 'eternal_promise',
    name: '永恒承诺',
    description: '达到灵魂伴侣等级',
    icon: '💍',
    rarity: 'legendary',
    condition: (state) => state.level === 5,
  },
  {
    id: 'intimacy_max',
    name: '满溢的爱',
    description: '亲密度达到 100',
    icon: '💯',
    rarity: 'legendary',
    condition: (state) => state.intimacy >= 100,
  },
  {
    id: 'special_event_first',
    name: '命运的邂逅',
    description: '首次触发约会事件',
    icon: '🎀',
    rarity: 'rare',
    condition: (state) => state.totalDateEvents >= 1,
  },
  {
    id: 'harem_master',
    name: '后宫之主',
    description: '解锁所有人格特质',
    icon: '👑',
    rarity: 'mythic',
    condition: (state) => state.unlockedPersonas.length >= 6,
  },
  // === 新增：与生理/情绪系统相关的成就 ===
  {
    id: 'always_fed',
    name: '投喂达人',
    description: '累计喂食 30 次',
    icon: '🍰',
    rarity: 'rare',
    condition: (state) => (state.todayFlags?.mealsHad ?? 0) >= 30, // 需要在 state 中累计
  },
  {
    id: 'night_companion',
    name: '深夜的陪伴',
    description: '在 TA 困了的时候说晚安',
    icon: '🌛',
    rarity: 'common',
    condition: (state) => {
      // 简化判断：说过晚安 + 精力低
      return state.todayFlags?.saidNight === true && state.vitals?.energy < 30;
    },
  },
];

// ============================================
// 成就检查
// ============================================

export function checkAchievements(
  state: SoulmateState,
): { state: SoulmateState; newAchievements: Achievement[] } {
  const newAchievements: Achievement[] = [];
  const updatedAchievements = [...state.achievements];

  for (const achievement of ACHIEVEMENTS) {
    if (!state.achievements.includes(achievement.id)) {
      try {
        if (achievement.condition(state)) {
          updatedAchievements.push(achievement.id);
          newAchievements.push(achievement);
        }
      } catch {
        // condition 可能因为旧 state 缺少新字段而报错，跳过
      }
    }
  }

  return {
    state: { ...state, achievements: updatedAchievements },
    newAchievements,
  };
}

// ============================================
// 格式化
// ============================================

const RARITY_STARS: Record<string, string> = {
  common: '⭐',
  rare: '⭐⭐',
  epic: '⭐⭐⭐',
  legendary: '⭐⭐⭐⭐',
  mythic: '⭐⭐⭐⭐⭐',
};

export function formatAchievements(unlockedIds: string[]): string {
  const lines: string[] = ['🏆 成就列表', ''];

  for (const ach of ACHIEVEMENTS) {
    const unlocked = unlockedIds.includes(ach.id);
    const status = unlocked ? '✅' : '🔒';
    const stars = RARITY_STARS[ach.rarity] || '⭐';
    lines.push(`${status} ${ach.icon} ${ach.name}  ${stars}`);
    lines.push(`   ${unlocked ? ach.description : '???'}`);
    lines.push('');
  }

  lines.push(`已解锁: ${unlockedIds.length}/${ACHIEVEMENTS.length}`);
  return lines.join('\n');
}
