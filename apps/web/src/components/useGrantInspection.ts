import { useEffect, useState } from 'react';
import type { GrantInspectionInput, GrantInspectionView } from '@ark-control/common';
import { request } from '@/api';

const path = '/management/dino-grants/inspect';
type InspectionState = { key: string; value?: GrantInspectionView; error?: string };

export function useGrantInspection(input: GrantInspectionInput | null, location: string) {
  const [attempt, retry] = useState(0);
  const [state, setState] = useState<InspectionState>();
  const body = input && location ? JSON.stringify(input) : '';
  const key = body + '|' + location + '|' + attempt;
  useEffect(() => {
    if (!body) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const deadline = Date.now() + 35000;
    const load = async (id?: string) => {
      try {
        const value = id
          ? await request<GrantInspectionView>(path + '/' + id)
          : await request<GrantInspectionView>(path, 'POST', JSON.parse(body));
        if (cancelled) return;
        if (
          value.status === 'queued' ||
          value.status === 'leased' ||
          value.status === 'executing'
        ) {
          if (Date.now() < deadline) timer = setTimeout(() => void load(value.id), 1200);
          else setState({ key, error: '地图暂未返回数据，请确认已加载新版发放插件后重试。' });
          return;
        }
        setState({ key, value });
      } catch (failure) {
        if (!cancelled)
          setState({
            key,
            error: failure instanceof Error ? failure.message : '读取失败，请重试。',
          });
      }
    };
    timer = setTimeout(() => void load(), 350);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [body, key]);
  return {
    value: body && state?.key === key ? state.value : undefined,
    error: body && state?.key === key ? state.error : undefined,
    loading: Boolean(body && state?.key !== key),
    retry: () => retry((value) => value + 1),
  };
}
