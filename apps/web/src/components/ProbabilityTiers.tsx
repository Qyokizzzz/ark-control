import { useState } from 'react';
import { Box, Button, IconButton, Stack, TextField, Typography } from '@mui/material';
import { TrashIcon } from '@phosphor-icons/react';
import { probabilityTotal } from '@ark-control/common';

interface Tier {
  value: number;
  probability: number;
}

export default function ProbabilityTiers({
  items,
  onChange,
  valueLabel,
  probabilityLabel,
  minValue,
  maxValue,
  unit,
  disabled,
  showFailure,
  error,
}: {
  items: Tier[];
  onChange: (items: Tier[]) => void;
  valueLabel: string;
  probabilityLabel: string;
  minValue: number;
  maxValue: number;
  unit: string;
  disabled: boolean;
  showFailure?: boolean;
  error?: string;
}) {
  const [valueText, setValueText] = useState('');
  const [probabilityText, setProbabilityText] = useState('');
  const value = Number(valueText);
  const probability = Number(probabilityText);
  const total = probabilityTotal(items);
  const decimal = (text: string) => /^\d+(\.\d{1,2})?$/.test(text);
  const exceeds = Number.isFinite(probability) && total + Math.round(probability * 100) > 10_000;
  const canAdd =
    items.length < 30 &&
    decimal(valueText) &&
    decimal(probabilityText) &&
    value >= minValue &&
    value <= maxValue &&
    probability >= 0 &&
    !exceeds;
  const add = () => {
    if (disabled || !canAdd) return;
    onChange([...items, { value, probability }]);
    setValueText('');
    setProbabilityText('');
  };
  return (
    <Stack spacing={1.25}>
      <Box
        sx={{
          display: 'grid',
          gap: 1,
          alignItems: 'start',
          gridTemplateColumns: {
            xs: 'repeat(2, minmax(0, 1fr))',
            sm: 'repeat(2, minmax(0, 1fr)) auto',
          },
        }}
      >
        <TextField
          label={valueLabel}
          type="number"
          size="small"
          disabled={disabled}
          value={valueText}
          onChange={(event) => setValueText(event.target.value)}
          slotProps={{ htmlInput: { min: minValue, max: maxValue, step: 0.01 } }}
        />
        <TextField
          label={probabilityLabel}
          type="number"
          size="small"
          disabled={disabled}
          value={probabilityText}
          onChange={(event) => setProbabilityText(event.target.value)}
          error={exceeds}
          helperText={exceeds ? '概率合计不能超过 100%。' : undefined}
          slotProps={{ htmlInput: { min: 0, max: 100, step: 0.01 } }}
        />
        <Button
          type="button"
          variant="outlined"
          disabled={disabled || !canAdd}
          onClick={add}
          sx={{ minHeight: 40, gridColumn: { xs: '1 / -1', sm: 'auto' } }}
        >
          确认
        </Button>
      </Box>
      {items.map(({ value: rate, probability: chance }, index) => (
        <Box
          key={index}
          sx={{
            display: 'grid',
            alignItems: 'center',
            px: 1,
            gridTemplateColumns: 'repeat(2, minmax(0, 1fr)) auto',
            borderRadius: 1,
            bgcolor: 'action.hover',
          }}
        >
          <Typography variant="body2">
            {rate}
            {unit}
          </Typography>
          <Typography variant="body2">{chance}%</Typography>
          <IconButton
            size="small"
            disabled={disabled}
            aria-label={'删除 ' + rate + unit + ' 的配置'}
            onClick={() => onChange(items.filter((_, item) => index !== item))}
          >
            <TrashIcon size={17} />
          </IconButton>
        </Box>
      ))}
      <Typography variant="caption" color={error ? 'error' : 'text.secondary'}>
        {error ??
          (showFailure
            ? '合计成功率 ' + total / 100 + '% · 失败率 ' + (10_000 - total) / 100 + '%'
            : '概率合计 ' + total / 100 + '%')}
      </Typography>
    </Stack>
  );
}
