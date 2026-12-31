import { expect, it } from 'vitest';
import { emptyPlayer } from '@ark-control/common';
import { playerSurvivors } from './player-survivors';

it('prefers the online map, then the last seen survivor when offline', () => {
  const player = emptyPlayer('cluster:a', '76561198000000001');
  const tribe = { id: '77', name: 'A' };
  player.survivors = {
    a: {
      id: '1',
      name: 'One',
      lastMapId: 'a',
      observedAt: '01',
      uploaded: false,
      maps: { a: { observedAt: '01', tribe } },
    },
    b: {
      id: '2',
      name: 'Two',
      lastMapId: 'b',
      observedAt: '02',
      uploaded: true,
      maps: { b: { observedAt: '02', tribe: null } },
    },
  };
  expect(playerSurvivors({ ...player, onlineMaps: ['a'] })).toMatchObject({
    characterId: '1',
    currentMapId: 'a',
    tribe,
  });
  expect(playerSurvivors(player)).toMatchObject({
    characterId: '2',
    current: { uploaded: true },
    tribe: null,
  });
});
