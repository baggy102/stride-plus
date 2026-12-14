import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, Pressable, ScrollView, ActivityIndicator, Modal, StyleSheet, useWindowDimensions, type ScrollViewInstance } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, { Easing, runOnJS, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { isAxiosError } from 'axios';
import { isNetworkError } from '@/api/errors';
import * as Location from 'expo-location';
import client, { BASE_URL } from '@/api/client';
import { RouteMap } from '@/components/RouteMap';
import { Wordmark } from '@/components/Wordmark';
import { SafetyMenu } from '@/components/SafetyMenu';
import { CARD_FULL, CARD_RADIUS, ExpandedCard, titleOf, type FeedRun } from '@/components/FeedCard';
import { useAuthStore } from '@/store/auth';
import { BackIcon, HeartIcon, RouteIcon } from '@/components/icons';
import { useCheer } from '@/components/useCheer';
import { useColors } from '@/theme/useColors';
import { FONT, monoLabel } from '@/theme/fonts';
import { elevationStyle, type Palette } from '@/theme/colors';
import { formatDuration, formatRunPace } from '@/utils/pace';
import { MOTION, useReducedMotion } from '@/utils/motion';

interface RunDetail {
  _id: string;
  userId: { _id: string; username: string; profileImageUrl?: string };
  route: { type: 'LineString'; coordinates: [number, number][] };
  distanceKm: number;
  paceSecPerKm: number;
  photoUrls: string[];
  description?: string;
  createdAt: string;
  /** 받은 응원 수 · 내가 응원했는지(지도 피드 마커와 같은 계산). 없으면 0 · false. 내 러닝이면 cheered는 늘 false */
  cheers?: number;
  cheered?: boolean;
}

type LoadState = 'loading' | 'ready' | 'notfound' | 'error';

const TOP_BAR = 60; // 위 여백 8 + 버튼 44 + 8
const OPEN_MS = 340;

const clamp01 = (v: number) => {
  'worklet';
  return Math.min(1, Math.max(0, v));
};

// Frost S10 러닝 상세(2026-11-15 확정 시안 16차): 피드에서 누른 카드가 그대로 맨 위 → 수치 3칸 → 지도 카드 → 코스 소개.
// 피드 · 캘린더에서 열면 그 카드 자리(from)에서 올라오고, 닫을 때는 반대로 돌아간다(R4). 동작 줄이기면 짧은 페이드
export default function RunDetailScreen() {
  const { id, from, src } = useLocalSearchParams<{ id: string; from?: string; src?: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width: screenW } = useWindowDimensions();
  const c = useColors();
  const styles = useMemo(() => makeStyles(c), [c]);
  const reduced = useReducedMotion();
  const [run, setRun] = useState<RunDetail | null>(null);
  const [state, setState] = useState<LoadState>('loading');
  const [placeName, setPlaceName] = useState<string | null>(null);
  const me = useAuthStore((s) => s.user?._id);

  const load = useCallback(async () => {
    setState('loading');
    try {
      const { data } = await client.get<RunDetail>(`/runs/${id}`);
      setRun(data);
      setState('ready');
    } catch (e) {
      setState(isAxiosError(e) && e.response?.status === 404 ? 'notfound' : 'error');
    }
  }, [id]);

  useEffect(() => { load(); }, [load]);

  // 장소: 출발 지점의 동네 이름(역지오코딩). 실패하면 「—」
  useEffect(() => {
    const start = run?.route.coordinates[0];
    if (!start) return;
    Location.reverseGeocodeAsync({ longitude: start[0], latitude: start[1] })
      .then(([place]) => {
        const name = place?.district ?? place?.subregion ?? place?.city ?? place?.name;
        if (name) setPlaceName(name);
      })
      .catch(() => {});
  }, [run]);

  // 열고 닫는 전환. t = 0(누른 카드 자리) ~ 1(상세). 앞 절반에 바탕이 덮이고, 뒤 절반에 위 바 · 수치 · 지도가 올라온다
  const heroTop = insets.top + TOP_BAR;
  const fromY = from !== undefined ? Number(from) : NaN;
  const fromCard = Number.isFinite(fromY) && !reduced;
  const offset = fromCard ? fromY - heroTop : 0;
  const heroFades = !fromCard || src === 'row';
  const t = useSharedValue(0);
  // 카드 자리에서 열 때는 데이터를 받아 맨 위 카드를 그릴 수 있을 때 시작한다. 늦으면(300ms) 먼저 바탕 · 위 바를 덮어
  // 뒤로 버튼이 보이게 한다(투명 모달이라 그 전에는 앞 화면만 보이고 조작이 막힌다)
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setWaited(true), 300);
    return () => clearTimeout(timer);
  }, []);
  const start = state !== 'loading' || waited || !fromCard;
  useEffect(() => {
    if (!start) return;
    t.value = withTiming(1, { duration: reduced ? MOTION.reduced : OPEN_MS, easing: Easing.out(Easing.cubic) });
  }, [start, reduced, t]);
  const scrollRef = useRef<ScrollViewInstance>(null);

  const goBack = () => (router.canGoBack() ? router.back() : router.replace('/(tabs)/feed'));
  const close = () => {
    // 맨 위 카드가 누른 카드 자리로 정확히 돌아가도록 스크롤을 먼저 맨 위로
    scrollRef.current?.scrollTo({ y: 0, animated: false });
    t.value = withTiming(0, { duration: reduced ? MOTION.reduced : OPEN_MS, easing: Easing.out(Easing.cubic) }, (done) => {
      if (done) runOnJS(goBack)();
    });
  };

  const bgStyle = useAnimatedStyle(() => ({ opacity: clamp01(t.value / 0.5) }));
  const heroStyle = useAnimatedStyle(() => ({
    opacity: heroFades ? clamp01(t.value / 0.5) : 1,
    transform: [{ translateY: (1 - t.value) * offset }],
  }));
  const restStyle = useAnimatedStyle(() => {
    const b = fromCard ? clamp01((t.value - 0.5) / 0.5) : t.value;
    return { opacity: b, transform: [{ translateY: fromCard ? (1 - b) * 48 : 0 }] };
  });

  const username = run?.userId.username || '알 수 없음';
  const cardW = screenW - 20;
  const feedRun: FeedRun | null = run ? { ...run, route: run.route.coordinates } : null;
  const hasPhoto = !!run?.photoUrls.length;
  const time = run && run.paceSecPerKm && run.distanceKm ? formatDuration(run.paceSecPerKm * run.distanceKm) : '--:--';
  // 코스 소개가 한 줄이면 위 한 줄(카드 이름)로 끝, 더 있으면 지도 아래에 전문
  const longIntro = !!run?.description && run.description.trim() !== titleOf(run);

  return (
    <View style={styles.root}>
      <Stack.Screen options={{ headerShown: false }} />
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: c.bg }, bgStyle]} />

      {/* 위쪽: 바탕 위 뒤로 · 작성자 · 신고 · 차단 메뉴(남의 러닝만, S13). 작성자가 없을 때(로딩 · 404 · 실패)만 워드마크 */}
      <Animated.View style={[styles.top, { paddingTop: insets.top + 8 }, restStyle]}>
        <Pressable accessibilityRole="button" accessibilityLabel="뒤로" onPress={close} style={styles.iconBtn}>
          <BackIcon size={24} color={c.text} />
        </Pressable>
        {state === 'ready' && run ? (
          <Pressable accessibilityRole="button" onPress={() => router.push(`/user/${run.userId._id}`)} style={styles.author}>
            <View style={styles.avatar}>
              <Text style={styles.avatarLetter}>{(username[0] ?? '?').toUpperCase()}</Text>
            </View>
            <Text style={styles.authorName} numberOfLines={1}>{username}</Text>
          </Pressable>
        ) : (
          <View style={styles.author}>
            <View style={styles.logo} pointerEvents="none">
              <Wordmark width={71} />
            </View>
          </View>
        )}
        {state === 'ready' && run && run.userId._id !== me && (
          <SafetyMenu
            label="러닝 메뉴"
            targetType="run"
            targetId={run._id}
            author={{ id: run.userId._id, username }}
            // 차단한 사용자의 러닝은 더 볼 수 없다 — 피드로(피드는 포커스 시 다시 불러온다)
            onBlocked={() => router.replace('/(tabs)/feed')}
          />
        )}
      </Animated.View>

      {state === 'loading' && (
        <View accessibilityLabel="불러오는 중" style={styles.center}>
          <ActivityIndicator color={c.value} size="large" />
        </View>
      )}

      {state === 'notfound' && (
        <Animated.View style={[styles.center, restStyle]}>
          <View style={styles.stateIcon}>
            <RouteIcon color={c.text2} size={28} />
          </View>
          <Text style={styles.stateTitle}>러닝을 찾을 수 없어요</Text>
          <Text style={styles.stateBody}>삭제되었거나 볼 수 없는 러닝이에요.</Text>
          <Pressable accessibilityRole="button" onPress={close} style={styles.stateBtnGhost}>
            <Text style={styles.stateBtnGhostText}>뒤로 가기</Text>
          </Pressable>
        </Animated.View>
      )}

      {state === 'error' && (
        <Animated.View style={[styles.center, restStyle]}>
          <Text style={styles.stateTitle}>불러오지 못했어요</Text>
          <Text style={styles.stateBody}>네트워크 연결을 확인해 주세요.</Text>
          <Pressable accessibilityRole="button" onPress={load} style={styles.stateBtn}>
            <Text style={styles.stateBtnText}>다시 시도</Text>
          </Pressable>
        </Animated.View>
      )}

      {state === 'ready' && run && feedRun && (
        <ScrollView ref={scrollRef} contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + 34 }]} showsVerticalScrollIndicator={false}>
          <Animated.View style={[styles.hero, heroStyle]}>
            <ExpandedCard run={feedRun} baseUrl={BASE_URL} liveMap pager mini={false} width={cardW} />
          </Animated.View>

          <Animated.View style={[styles.rest, restStyle]}>
            {/* 수치 3칸: 라벨은 요약 화면과 같은 모노 TIME · PACE, 장소는 라벨 없이 동네 이름만(Q4) */}
            <View accessibilityLabel="러닝 기록" style={styles.stats}>
              <View style={styles.stat}>
                <Text style={styles.statLabel}>TIME</Text>
                <Text style={styles.statValue}>{time}</Text>
              </View>
              <View style={[styles.stat, styles.statWide, styles.statDivider]}>
                <Text style={styles.statLabel}>PACE</Text>
                <View style={styles.paceRow}>
                  <Text style={styles.statValue}>{formatRunPace(run.paceSecPerKm, run.distanceKm)}</Text>
                  <Text style={styles.statUnit}>/KM</Text>
                </View>
              </View>
              <View accessible accessibilityLabel={`장소 ${placeName ?? '모름'}`} style={[styles.stat, styles.statDivider, styles.statCenter]}>
                <Text style={styles.statText} numberOfLines={1}>{placeName ?? '—'}</Text>
              </View>
            </View>

            {/* 사진이 있는 기록만 아래에 지도 카드(사진이 없으면 맨 위가 지도) */}
            {hasPhoto && (
              <View style={styles.mapCard}>
                <RouteMap coordinates={run.route.coordinates} fit="route" kmTicks style={StyleSheet.absoluteFill} />
              </View>
            )}

            {longIntro && (
              <View accessibilityLabel="코스 소개" style={styles.intro}>
                <Text style={styles.introLabel}>코스 소개</Text>
                <Text style={styles.introText}>{run.description}</Text>
              </View>
            )}

            {/* 다 본 뒤 응원(코스 소개 아래). 내 러닝은 버튼 대신 받은 수만(포스터 카드와 같게) */}
            <CheerButton runId={run._id} initial={{ cheers: run.cheers ?? 0, cheered: run.cheered ?? false }} mine={run.userId._id === me} c={c} styles={styles} />

            {/* 내 러닝만: 이 러닝 하나 삭제(C7). 지우면 앞 화면으로 돌아가고, 피드·프로필은 포커스 때 다시 불러온다 */}
            {run.userId._id === me && <DeleteRunButton runId={run._id} onDeleted={close} styles={styles} />}
          </Animated.View>
        </ScrollView>
      )}
    </View>
  );
}

// 러닝 상세의 응원 버튼. 실패하면(네트워크 · 공개 안 된 러닝 404) 되돌리고 표준 문구를 아래에 한 줄
function CheerButton({ runId, initial, mine, c, styles }: {
  runId: string; initial: { cheers: number; cheered: boolean }; mine: boolean; c: Palette; styles: ReturnType<typeof makeStyles>;
}) {
  const [failText, setFailText] = useState<string | null>(null);
  const { cheer, toggle } = useCheer(runId, initial, {
    disabled: mine,
    onError: (e) => setFailText(`응원하지 못했어요. ${isNetworkError(e) ? '네트워크 연결을 확인하고 ' : ''}다시 시도해 주세요.`),
  });
  const press = () => {
    setFailText(null);
    toggle();
  };
  return (
    <View style={styles.cheerWrap}>
      <Pressable
        accessibilityRole={mine ? undefined : 'button'}
        accessibilityLabel={mine ? `응원 ${cheer.cheers}개` : cheer.cheered ? `응원 취소, 지금 ${cheer.cheers}개` : `응원하기, 지금 ${cheer.cheers}개`}
        accessibilityState={mine ? undefined : { selected: cheer.cheered }}
        disabled={mine}
        onPress={press}
        style={styles.cheerBtn}
      >
        <HeartIcon size={18} color={c.hype} filled={cheer.cheered || mine} />
        <Text style={styles.cheerLabel}>{mine ? '응원' : '응원하기'}</Text>
        <Text style={[styles.cheerCount, { color: c.hype }]}>{cheer.cheers}</Text>
      </Pressable>
      {failText && <Text accessibilityLiveRegion="polite" style={styles.cheerFail}>{failText}</Text>}
    </View>
  );
}

// 내 러닝 삭제 버튼과 확인 모달. 서버가 러닝·응원·사진을 함께 지운다(DELETE /runs/:id)
function DeleteRunButton({ runId, onDeleted, styles }: {
  runId: string; onDeleted: () => void; styles: ReturnType<typeof makeStyles>;
}) {
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [failText, setFailText] = useState<string | null>(null);
  const dismiss = () => {
    if (deleting) return;
    setOpen(false);
    setFailText(null);
  };
  const confirm = async () => {
    setDeleting(true);
    setFailText(null);
    try {
      await client.delete(`/runs/${runId}`);
      setOpen(false);
      onDeleted();
    } catch (e) {
      // 이미 지워진 러닝(404)이면 지운 것으로 본다
      if (isAxiosError(e) && e.response?.status === 404) {
        setOpen(false);
        onDeleted();
        return;
      }
      setFailText(`삭제하지 못했어요. ${isNetworkError(e) ? '네트워크 연결을 확인하고 ' : ''}다시 시도해 주세요.`);
    } finally {
      setDeleting(false);
    }
  };
  return (
    <>
      <Pressable accessibilityRole="button" onPress={() => setOpen(true)} style={styles.deleteBtn}>
        <Text style={styles.deleteLabel}>이 러닝 삭제</Text>
      </Pressable>
      <Modal transparent visible={open} animationType="fade" onRequestClose={dismiss}>
        <Pressable accessibilityLabel="닫기" style={styles.scrim} onPress={dismiss} />
        <View style={styles.dialogWrap} pointerEvents="box-none">
          <View style={styles.dialog}>
            <Text style={styles.dialogTitle}>이 러닝을 삭제할까요?</Text>
            <Text style={styles.dialogText}>경로·기록·사진·코스 소개와 받은 응원이 함께 삭제되고, 지도와 프로필에서 사라져요.</Text>
            <Text style={styles.irreversible}>삭제한 뒤에는 되돌릴 수 없어요.</Text>
            {failText && <Text accessibilityLiveRegion="polite" style={styles.dialogFail}>{failText}</Text>}
            <View style={styles.dialogButtons}>
              <Pressable accessibilityRole="button" disabled={deleting} onPress={dismiss} style={[styles.pill, styles.pillNeutral]}>
                <Text style={styles.pillNeutralText}>취소</Text>
              </Pressable>
              <Pressable accessibilityRole="button" disabled={deleting} onPress={confirm} style={[styles.pill, styles.pillDanger]}>
                {deleting ? <ActivityIndicator color="#FFFFFF" /> : <Text style={styles.pillDangerText}>삭제</Text>}
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </>
  );
}

const makeStyles = (c: Palette) => StyleSheet.create({
  root: { flex: 1 },
  top: { paddingHorizontal: 6, paddingBottom: 8, flexDirection: 'row', alignItems: 'center', gap: 8 },
  logo: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
  iconBtn: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  author: { flex: 1, minWidth: 0, height: 44, flexDirection: 'row', alignItems: 'center', gap: 10 },
  avatar: { width: 32, height: 32, borderRadius: 16, backgroundColor: c.accent, alignItems: 'center', justifyContent: 'center' },
  avatarLetter: { fontFamily: FONT.semibold, fontSize: 14, color: c.ink },
  authorName: { flexShrink: 1, fontFamily: FONT.semibold, fontSize: 16, color: c.text },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24, gap: 12 },
  stateIcon: {
    width: 72, height: 72, borderRadius: 36, alignItems: 'center', justifyContent: 'center',
    backgroundColor: c.surface, borderWidth: 1, borderColor: c.border,
  },
  stateTitle: { marginTop: 8, fontFamily: FONT.semibold, fontSize: 20, lineHeight: 28, color: c.text, textAlign: 'center' },
  stateBody: { fontFamily: FONT.regular, fontSize: 15, lineHeight: 22, color: c.text2, textAlign: 'center' },
  stateBtn: { marginTop: 16, width: 200, height: 52, borderRadius: 26, backgroundColor: c.accent, alignItems: 'center', justifyContent: 'center' },
  stateBtnText: { fontFamily: FONT.semibold, fontSize: 16, color: c.ink },
  stateBtnGhost: {
    marginTop: 16, width: 200, height: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center',
    backgroundColor: c.surface, borderWidth: 1, borderColor: c.border,
  },
  stateBtnGhostText: { fontFamily: FONT.semibold, fontSize: 16, color: c.text },
  body: { paddingHorizontal: 10, gap: 10 },
  hero: { height: CARD_FULL, borderRadius: CARD_RADIUS, overflow: 'hidden', backgroundColor: c.surface },
  rest: { gap: 10 },
  stats: { flexDirection: 'row', paddingVertical: 16, borderRadius: 22, backgroundColor: c.surface },
  stat: { flex: 1, minWidth: 0, paddingHorizontal: 16, gap: 6 },
  statWide: { flex: 1.2 },
  statDivider: { borderLeftWidth: 1, borderLeftColor: c.border },
  statCenter: { justifyContent: 'center' },
  // 요약 화면 TIME · PACE와 같은 모노 라벨
  statLabel: { ...monoLabel(11), lineHeight: 16, color: c.text2 },
  statValue: { fontFamily: FONT.num, fontSize: 22, lineHeight: 26, color: c.text, fontVariant: ['tabular-nums'] },
  paceRow: { flexDirection: 'row', alignItems: 'baseline' },
  statUnit: { ...monoLabel(12, 0.07), marginLeft: 2, color: c.text2 },
  statText: { fontFamily: FONT.semibold, fontSize: 16, lineHeight: 26, color: c.text },
  mapCard: { height: 224, borderRadius: 22, overflow: 'hidden', backgroundColor: c.map.bg },
  intro: { marginTop: 8, paddingHorizontal: 10, gap: 4 },
  introLabel: { fontFamily: FONT.semibold, fontSize: 13, lineHeight: 18, color: c.text2 },
  introText: { fontFamily: FONT.regular, fontSize: 15, lineHeight: 23, color: c.text },
  cheerWrap: { gap: 8 },
  cheerBtn: {
    height: 52, borderRadius: 22, backgroundColor: c.surface,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
  },
  cheerLabel: { fontFamily: FONT.semibold, fontSize: 15, color: c.text },
  cheerCount: { fontFamily: FONT.num, fontSize: 15, lineHeight: 18 },
  cheerFail: { paddingHorizontal: 10, fontFamily: FONT.regular, fontSize: 13, lineHeight: 18, color: c.danger, textAlign: 'center' },
  deleteBtn: { marginTop: 14, height: 48, alignItems: 'center', justifyContent: 'center' },
  deleteLabel: { fontFamily: FONT.semibold, fontSize: 15, color: c.danger },
  // 계정 삭제 확인(설정 S12)과 같은 모달 모양
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: c.scrim },
  dialogWrap: { flex: 1, justifyContent: 'center', paddingHorizontal: 32 },
  dialog: { paddingTop: 24, paddingHorizontal: 20, paddingBottom: 20, borderRadius: 22, backgroundColor: c.surface, gap: 14, ...elevationStyle(c) },
  dialogTitle: { fontFamily: FONT.semibold, fontSize: 18, lineHeight: 26, color: c.text },
  dialogText: { fontFamily: FONT.regular, fontSize: 15, lineHeight: 22, color: c.text },
  dialogFail: { fontFamily: FONT.regular, fontSize: 14, lineHeight: 20, color: c.text2 },
  irreversible: { fontFamily: FONT.semibold, fontSize: 15, lineHeight: 22, color: c.danger },
  dialogButtons: { marginTop: 6, flexDirection: 'row', gap: 10 },
  pill: { flex: 1, height: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center' },
  pillNeutral: { backgroundColor: c.surface2 },
  pillNeutralText: { fontFamily: FONT.semibold, fontSize: 16, color: c.text },
  pillDanger: { backgroundColor: c.danger },
  pillDangerText: { fontFamily: FONT.semibold, fontSize: 16, color: '#FFFFFF' },
});
