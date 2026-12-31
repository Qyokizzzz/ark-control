import { expect, it } from 'vitest';
import { emptyPlayer } from '@ark-control/common';
import { survivorProfiles } from './player-profiles';

it('preserves independent tribes across maps and survivors, including legacy data', () => {
  const player = emptyPlayer('cluster:a', '76561198000000001');
  const tribe = { id: '77', name: 'A' };
  player.mapProfiles = {
    a: {
      character: { value: { id: '1', level: 1 }, observedAt: '01' },
      tribe: { value: tribe, observedAt: '01' },
    },
  };
  const event = { id: '1', name: 'One', mapId: 'b', at: '02' };
  player.survivors = survivorProfiles(player, { ...event, tribe: null });
  player.survivors = survivorProfiles(player, { ...event, id: '2', name: 'Two', at: '03', tribe });
  expect(player.survivors['1']?.maps.a?.tribe).toEqual(tribe);
  expect(player.survivors['1']?.maps.b?.tribe).toBeNull();
  expect(player.survivors['2']?.maps.b?.tribe).toEqual(tribe);
});

it('keeps upload status until a newer sighting, even with reordered events', () => {
  const player = emptyPlayer('cluster:a', '76561198000000001');
  const event = { id: '1', name: 'One', mapId: 'a', at: '02' };
  player.survivors = survivorProfiles(player, { ...event, uploaded: true });
  player.survivors = survivorProfiles(player, event);
  expect(player.survivors['1']?.uploaded).toBe(true);
  player.survivors = survivorProfiles(player, { ...event, mapId: 'b', at: '04' });
  expect(survivorProfiles(player, { ...event, uploaded: true })['1']).toMatchObject({
    uploaded: false,
    lastMapId: 'b',
  });
});
