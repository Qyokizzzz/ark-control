import { useState } from 'react';
import { Button, IconButton, Stack, TextField, Typography } from '@mui/material';
import { TrashIcon } from '@phosphor-icons/react';
import { lotteryPrizeLabel } from '@ark-control/common';
import type { PlayerLotteryPrize } from '@ark-control/common';
import DinoGrantDialog from './DinoGrantDialog';
import FormDialog from './FormDialog';
import MaterialGrantDialog from './MaterialGrantDialog';

export default function LotteryPrizeEditor({
  prizes,
  canConfigure,
  disabled,
  onChange,
}: {
  prizes: PlayerLotteryPrize[];
  canConfigure: boolean;
  disabled: boolean;
  onChange: (prizes: PlayerLotteryPrize[]) => void;
}) {
  const [dialog, setDialog] = useState<{ kind: PlayerLotteryPrize['kind']; index?: number }>();
  const close = () => setDialog(undefined);
  const selected = dialog?.index === undefined ? undefined : prizes[dialog.index];
  const weight = selected?.weight ?? 1;
  const save = (prize: PlayerLotteryPrize) => {
    onChange(
      dialog?.index === undefined
        ? [...prizes, prize]
        : prizes.map((item, i) => (i === dialog.index ? prize : item)),
    );
    close();
  };

  return (
    <Stack spacing={1.5}>
      <Stack
        direction={{ xs: 'column', sm: 'row' }}
        gap={1}
        justifyContent="space-between"
        alignItems={{ xs: 'start', sm: 'center' }}
      >
        <Typography variant="subtitle1">每日抽奖奖池</Typography>
        {canConfigure && (
          <Stack direction="row" flexWrap="wrap" gap={1}>
            {(
              [
                { kind: 'coins', label: '添加金币' },
                { kind: 'dino', label: '添加恐龙' },
                { kind: 'materials', label: '添加物资' },
              ] as const
            ).map(({ kind, label }) => (
              <Button
                key={kind}
                variant="outlined"
                size="small"
                disabled={disabled || prizes.length >= 30}
                onClick={() => setDialog({ kind })}
              >
                {label}
              </Button>
            ))}
          </Stack>
        )}
      </Stack>
      <Typography variant="body2" color="text.secondary">
        每日免费抽一次，中奖概率按权重分配。金币填 0
        表示未中奖。恐龙和物资由发放插件在中奖玩家上线后发放。
      </Typography>
      {prizes.map((prize, index) => (
        <Stack key={index} direction="row" alignItems="center" spacing={1.5}>
          {canConfigure ? (
            <Button
              onClick={() => setDialog({ kind: prize.kind, index })}
              disabled={disabled}
              sx={{
                flex: 1,
                minWidth: 0,
                justifyContent: 'flex-start',
                textAlign: 'left',
                overflowWrap: 'anywhere',
              }}
            >
              {lotteryPrizeLabel(prize)}
            </Button>
          ) : (
            <Typography variant="body2" sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
              {lotteryPrizeLabel(prize)}
            </Typography>
          )}
          <TextField
            size="small"
            type="number"
            label="权重"
            disabled={disabled}
            value={prize.weight}
            error={!Number.isInteger(prize.weight) || prize.weight < 1 || prize.weight > 10000}
            onChange={(event) =>
              onChange(
                prizes.map((item, i) =>
                  i === index ? { ...item, weight: Number(event.target.value) } : item,
                ),
              )
            }
            slotProps={{ htmlInput: { min: 1, max: 10000, step: 1 } }}
            sx={{ width: 100 }}
          />
          {canConfigure && (
            <IconButton
              aria-label="移除奖项"
              disabled={disabled}
              onClick={() => onChange(prizes.filter((_, i) => i !== index))}
            >
              <TrashIcon size={19} />
            </IconButton>
          )}
        </Stack>
      ))}
      {dialog?.kind === 'coins' && (
        <FormDialog
          title={selected ? '编辑金币奖项' : '添加金币'}
          fields={[
            {
              key: 'coins',
              label: '金币数量',
              kind: 'number',
              required: true,
              min: 0,
              max: 100000000,
              step: '1',
            },
          ]}
          initial={{ coins: String(selected?.kind === 'coins' ? selected.coins : 0) }}
          onClose={close}
          submitLabel="确定"
          onSubmit={async ({ coins }) => {
            const amount = Number(coins);
            if (!Number.isInteger(amount) || amount < 0 || amount > 100000000)
              throw new Error('请输入 0～100,000,000 的整数。');
            save({ kind: 'coins', coins: amount, weight });
          }}
        />
      )}
      {dialog?.kind === 'dino' && (
        <DinoGrantDialog
          initial={selected?.kind === 'dino' ? selected : undefined}
          onClose={close}
          onPrize={(prize) => save({ ...prize, kind: 'dino', weight })}
        />
      )}
      {dialog?.kind === 'materials' && (
        <MaterialGrantDialog
          initial={selected?.kind === 'materials' ? selected : undefined}
          onClose={close}
          onPrize={(prize) => save({ ...prize, kind: 'materials', weight })}
        />
      )}
    </Stack>
  );
}
