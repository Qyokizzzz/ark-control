import { useEffect, useState } from 'react';
import type { GrantInspectionInput, GrantInspectionView } from '@ark-control/common';
import { request } from '@/api';

const path = '/management/dino-grants/inspect';
type InspectionState = { key: string; value?: GrantInspectionView; error?: string };

export async function readGrantInspection(input: GrantInspectionInput, signal?: AbortSignal) {
  const deadline = Date.now() + 35000;
  let value = await request<GrantInspectionView>(path, 'POST', input);
  while (['queued', 'leased', 'executing'].includes(value.status)) {
    if (Date.now() >= deadline)
      throw new Error('地图暂未返回数据，请确认已加载新版发放插件后重试。');
    await new Promise((resolve) => setTimeout(resolve, 1200));
    signal?.throwIfAborted();
    value = await request<GrantInspectionView>(path + '/' + value.id);
  }
  return value;
}

export function useGrantInspection(input: GrantInspectionInput | null, location: string) {
  const [attempt, retry] = useState(0);
  const [state, setState] = useState<InspectionState>();
  const body = input && location ? JSON.stringify(input) : '';
  const key = body + '|' + location + '|' + attempt;
  useEffect(() => {
    if (!body) return;
    const controller = new AbortController();
    const load = async () => {
      try {
        const value = await readGrantInspection(JSON.parse(body), controller.signal);
        if (!controller.signal.aborted) setState({ key, value });
      } catch (failure) {
        if (!controller.signal.aborted)
          setState({
            key,
            error: failure instanceof Error ? failure.message : '读取失败，请重试。',
          });
      }
    };
    const timer = setTimeout(() => void load(), 350);
    return () => {
      controller.abort();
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
