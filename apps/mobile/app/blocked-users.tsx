import { useCallback, useEffect, useMemo, useState } from 'react';
import { View, Text, Pressable, ScrollView, ActivityIndicator, StyleSheet } from 'react-native';
import { Stack, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import client from '@/api/client';
import { BackIcon } from '@/components/icons';
import { useColors } from '@/theme/useColors';
import { FONT } from '@/theme/fonts';
import type { Palette } from '@/theme/colors';

type BlockedUser = { _id: string; username: string };
type LoadState = 'loading' | 'ready' | 'failed';

// 차단한 사용자(C10). 설정에서 연다. 해제하면 서로의 러닝이 다시 보인다(차단은 양방향 — 서버 RunsService.hiddenUserIds)
export default function BlockedUsersScreen() {
  const c = useColors();
  const styles = useMemo(() => makeStyles(c), [c]);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [users, setUsers] = useState<BlockedUser[]>([]);
  const [state, setState] = useState<LoadState>('loading');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [failedId, setFailedId] = useState<string | null>(null);

  const goBack = () => (router.canGoBack() ? router.back() : router.replace('/settings'));

  const load = useCallback(async () => {
    setState('loading');
    try {
      const { data } = await client.get<BlockedUser[]>('/users/me/blocks');
      setUsers(data);
      setState('ready');
    } catch {
      setState('failed');
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const unblock = async (user: BlockedUser) => {
    setBusyId(user._id);
    setFailedId(null);
    try {
      await client.delete(`/users/${user._id}/block`);
      setUsers((prev) => prev.filter((item) => item._id !== user._id));
    } catch {
      setFailedId(user._id);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <View style={styles.root}>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={[styles.header, { paddingTop: insets.top }]}>
        <Pressable accessibilityRole="button" accessibilityLabel="뒤로" onPress={goBack} style={styles.iconBtn}>
          <BackIcon size={24} color={c.text} />
        </Pressable>
        <Text accessibilityRole="header" style={styles.headerTitle}>차단한 사용자</Text>
        <View style={styles.iconBtn} />
      </View>

      <ScrollView contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + 24 }]}>
        <Text style={styles.caption}>차단을 해제하면 서로의 러닝이 다시 보여요.</Text>
        {state === 'loading' && <ActivityIndicator style={styles.center} color={c.text2} />}
        {state === 'failed' && (
          <View style={styles.center}>
            <Text style={styles.caption}>목록을 불러오지 못했어요. 네트워크 연결을 확인해 주세요.</Text>
            <Pressable accessibilityRole="button" onPress={load} style={styles.retry}>
              <Text style={styles.retryText}>다시 시도</Text>
            </Pressable>
          </View>
        )}
        {state === 'ready' && users.length === 0 && <Text style={[styles.caption, styles.center]}>차단한 사용자가 없어요.</Text>}
        {state === 'ready' && users.length > 0 && (
          <View style={styles.group}>
            {users.map((user, index) => (
              <View key={user._id} style={[styles.row, index > 0 && styles.rowDivider]}>
                <View style={styles.rowText}>
                  <Text style={styles.rowLabel} numberOfLines={1}>{user.username || '이름 없음'}</Text>
                  {failedId === user._id && <Text style={styles.failed}>해제하지 못했어요. 다시 시도해 주세요.</Text>}
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${user.username} 차단 해제`}
                  disabled={busyId !== null}
                  onPress={() => unblock(user)}
                  style={styles.unblock}
                >
                  {busyId === user._id ? <ActivityIndicator color={c.text} /> : <Text style={styles.unblockText}>차단 해제</Text>}
                </Pressable>
              </View>
            ))}
          </View>
        )}
      </ScrollView>
    </View>
  );
}

const makeStyles = (c: Palette) => StyleSheet.create({
  root: { flex: 1, backgroundColor: c.bg },
  header: { paddingHorizontal: 8, minHeight: 56, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  iconBtn: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  headerTitle: { fontFamily: FONT.semibold, fontSize: 16, lineHeight: 22, color: c.text },
  body: { paddingHorizontal: 16, paddingTop: 12, gap: 12 },
  caption: { paddingHorizontal: 4, fontFamily: FONT.regular, fontSize: 14, lineHeight: 20, color: c.text2 },
  center: { marginTop: 24, alignItems: 'center', gap: 12 },
  retry: { height: 44, paddingHorizontal: 20, borderRadius: 22, backgroundColor: c.surface2, alignItems: 'center', justifyContent: 'center' },
  retryText: { fontFamily: FONT.semibold, fontSize: 15, color: c.text },
  group: { borderRadius: 16, backgroundColor: c.surface, borderWidth: 1, borderColor: c.border, overflow: 'hidden' },
  row: { minHeight: 60, paddingHorizontal: 16, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', gap: 12 },
  rowDivider: { borderTopWidth: 1, borderTopColor: c.border },
  rowText: { flex: 1, gap: 2 },
  rowLabel: { fontFamily: FONT.regular, fontSize: 16, color: c.text },
  failed: { fontFamily: FONT.regular, fontSize: 13, lineHeight: 18, color: c.danger },
  unblock: { minWidth: 92, height: 40, paddingHorizontal: 14, borderRadius: 20, backgroundColor: c.surface2, alignItems: 'center', justifyContent: 'center' },
  unblockText: { fontFamily: FONT.semibold, fontSize: 14, color: c.text },
});
