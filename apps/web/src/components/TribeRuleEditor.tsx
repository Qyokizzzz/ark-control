import { useCallback, useState } from 'react';
import {
  Alert,
  Autocomplete,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  MenuItem,
  Stack,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import { DateTimePicker, LocalizationProvider, TimePicker } from '@mui/x-date-pickers';
import { AdapterDayjs } from '@mui/x-date-pickers/AdapterDayjs';
import { zhCN } from '@mui/x-date-pickers/locales';
import dayjs from 'dayjs';
import type { Dayjs } from 'dayjs';
import utc from 'dayjs/plugin/utc';
import timezone from 'dayjs/plugin/timezone';
import 'dayjs/locale/zh-cn';
import { useTranslation } from 'react-i18next';
import { tribeRuleSchema } from '@ark-control/common';
import type { TribeProtectionView, TribeRule } from '@ark-control/common';

dayjs.extend(utc);
dayjs.extend(timezone);
const zone = 'Asia/Shanghai';
const steps = { hours: 1, minutes: 1, seconds: 1 };
const seconds = (value: Dayjs) => value.hour() * 3600 + value.minute() * 60 + value.second();
const labels = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
type Props = {
  rule?: TribeRule;
  tribes: TribeProtectionView['tribes'];
  saving: boolean;
  close: () => void;
  save: (rule: TribeRule) => Promise<void>;
};
export default function TribeRuleEditor({ rule, tribes, saving, close, save }: Props) {
  const { t, i18n } = useTranslation();
  const chinese = i18n.language.startsWith('zh');
  const [all, setAll] = useState(rule?.tribe === 0);
  const [target, setTarget] = useState(rule?.tribe ? String(rule.tribe) : '');
  const [weekly, setWeekly] = useState(rule?.days !== 0);
  const [mask, setMask] = useState(rule?.days || 31);
  const [whole, setWhole] = useState(
    !rule || !rule.days || (rule.start === 0 && rule.end === 86400),
  );
  const today = dayjs().tz(zone).startOf('day');
  const [from, setFrom] = useState<Dayjs | null>(() =>
    today.add(rule?.days ? rule.start : 0, 'second'),
  );
  const [to, setTo] = useState<Dayjs | null>(() =>
    today.add(rule?.days && !whole ? rule.end : 64800, 'second'),
  );
  const [start, setStart] = useState<Dayjs | null>(() =>
    rule && !rule.days ? dayjs.unix(rule.start).tz(zone) : dayjs().tz(zone).millisecond(0),
  );
  const [end, setEnd] = useState<Dayjs | null>(() =>
    rule && !rule.days
      ? dayjs.unix(rule.end).tz(zone)
      : dayjs().tz(zone).add(1, 'day').millisecond(0),
  );
  const [error, setError] = useState('');
  const [invalid, setInvalid] = useState<Record<string, boolean>>({});
  const picker = (key: string) => ({
    timezone: zone,
    ampm: false,
    timeSteps: steps,
    onError: (err: unknown) => setInvalid((old) => ({ ...old, [key]: !!err })),
    sx: { flex: 1, minWidth: 0 },
  });
  const handleSaveClick = useCallback(async () => {
    if (!all && (!/^[1-9]\d{0,9}$/.test(target) || Number(target) > 2147483647))
      return setError(t('请选择部落或输入有效的部落 ID。'));
    if (weekly && !mask) return setError(t('请至少选择一天。'));
    const a = weekly ? from : start,
      b = weekly ? to : end;
    const full = weekly && whole;
    if (
      !full &&
      (!a?.isValid() ||
        !b?.isValid() ||
        (weekly ? invalid.from || invalid.to : invalid.start || invalid.end))
    )
      return setError(t('请填写完整的时间。'));
    const result = tribeRuleSchema.safeParse({
      tribe: all ? 0 : Number(target),
      enabled: rule?.enabled ?? true,
      days: weekly ? mask : 0,
      start: full ? 0 : weekly ? seconds(from!) : start!.unix(),
      end: full ? 86400 : weekly ? seconds(to!) : end!.unix(),
    });
    if (!result.success)
      return setError(t(weekly ? '起止时间相同时请勾选全天。' : '结束时间必须晚于开始时间。'));
    try {
      await save(result.data);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [all, target, weekly, mask, whole, from, to, start, end, invalid, save, rule, t]);
  return (
    <LocalizationProvider
      dateAdapter={AdapterDayjs}
      adapterLocale={chinese ? 'zh-cn' : 'en'}
      localeText={
        chinese ? zhCN.components.MuiLocalizationProvider.defaultProps.localeText : undefined
      }
    >
      <Dialog open fullWidth maxWidth="sm" onClose={saving ? undefined : close}>
        <DialogTitle>{t(rule ? '编辑保护规则' : '添加保护规则')}</DialogTitle>
        <DialogContent dividers>
          <Stack spacing={2.5} sx={{ pt: 1 }}>
            <TextField
              select
              label={t('保护对象')}
              value={all ? 'all' : 'one'}
              onChange={(e) => setAll(e.target.value === 'all')}
            >
              <MenuItem value="one">{t('指定部落')}</MenuItem>
              <MenuItem value="all">{t('所有部落')}</MenuItem>
            </TextField>
            {!all && (
              <Autocomplete
                freeSolo
                options={tribes.map((x) => x.name + ' · ' + x.tribeId)}
                inputValue={target}
                onInputChange={(_, value, reason) =>
                  setTarget(
                    reason === 'selectOption' || reason === 'reset'
                      ? (value.split(' · ').at(-1) ?? '')
                      : value,
                  )
                }
                renderInput={(params) => (
                  <TextField
                    {...params}
                    label={t('搜索部落或输入部落 ID')}
                    helperText={tribes.find((x) => x.tribeId === target)?.name}
                  />
                )}
              />
            )}
            <TextField
              select
              label={t('保护类型')}
              value={weekly ? 'weekly' : 'once'}
              onChange={(e) => setWeekly(e.target.value === 'weekly')}
            >
              <MenuItem value="weekly">{t('周期性保护')}</MenuItem>
              <MenuItem value="once">{t('一次性保护')}</MenuItem>
            </TextField>
            {weekly && (
              <Stack spacing={1}>
                <ToggleButtonGroup
                  size="small"
                  fullWidth
                  color="primary"
                  value={labels.filter((_, i) => mask & (1 << i))}
                  onChange={(_, values: string[]) =>
                    setMask(values.reduce((n, v) => n | (1 << labels.indexOf(v)), 0))
                  }
                >
                  {labels.map((v) => (
                    <ToggleButton key={v} value={v} sx={{ px: 0 }}>
                      {t(v)}
                    </ToggleButton>
                  ))}
                </ToggleButtonGroup>
                <FormControlLabel
                  control={
                    <Checkbox checked={whole} onChange={(e) => setWhole(e.target.checked)} />
                  }
                  label={t('全天')}
                />
              </Stack>
            )}
            {!weekly ? (
              <>
                <DateTimePicker
                  {...picker('start')}
                  label={t('开始时间')}
                  format="YYYY-MM-DD HH:mm:ss"
                  views={['year', 'month', 'day', 'hours', 'minutes', 'seconds']}
                  value={start}
                  onChange={setStart}
                />
                <DateTimePicker
                  {...picker('end')}
                  label={t('结束时间')}
                  format="YYYY-MM-DD HH:mm:ss"
                  views={['year', 'month', 'day', 'hours', 'minutes', 'seconds']}
                  value={end}
                  onChange={setEnd}
                />
              </>
            ) : (
              !whole && (
                <Stack direction={{ xs: 'column', sm: 'row' }} gap={2}>
                  <TimePicker
                    {...picker('from')}
                    label={t('开始时间')}
                    format="HH:mm:ss"
                    views={['hours', 'minutes', 'seconds']}
                    value={from}
                    onChange={setFrom}
                  />
                  <TimePicker
                    {...picker('to')}
                    label={t('结束时间')}
                    format="HH:mm:ss"
                    views={['hours', 'minutes', 'seconds']}
                    value={to}
                    onChange={setTo}
                  />
                </Stack>
              )
            )}
            <Typography variant="body2" color="text.secondary">
              {t('北京时间，到达结束时间即停止保护。')}{' '}
              {t(weekly ? '结束时间早于开始时间时，保护延续至次日。' : '到期后不会自动续期。')}
            </Typography>
            {error && <Alert severity="error">{error}</Alert>}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button disabled={saving} onClick={close}>
            {t('取消')}
          </Button>
          <Button disabled={saving} variant="contained" onClick={() => void handleSaveClick()}>
            {t('保存')}
          </Button>
        </DialogActions>
      </Dialog>
    </LocalizationProvider>
  );
}
