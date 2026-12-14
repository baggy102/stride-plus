import '../styles';
import '@/tasks/locationTask'; // 백그라운드 위치 태스크 등록(모듈 최상위)
import '@/native/liveActivity'; // 기록 중 러닝 → 잠금화면 Live Activity(iOS)
import { useEffect, useMemo } from 'react';
import { AppState, View } from 'react-native';
import { LoadingView } from '@/components/LoadingView';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { Stack, useRouter, useSegments, useRootNavigationState } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { vars } from 'nativewind';
import { useFonts } from 'expo-font';
import { FONT_ASSETS } from '@/theme/fonts';
import { useAuthStore } from '@/store/auth';
import { useThemeStore } from '@/store/theme';
import { registerUnauthenticatedHandler } from '@/api/client';
import { useColors, useScheme } from '@/theme/useColors';
import { toRgbChannels } from '@/theme/colors';
import { MOTION } from '@/utils/motion';

export default function RootLayout() {
  const { isAuthenticated, isHydrating, hydrate, logout } = useAuthStore();
  const hydrateTheme = useThemeStore((s) => s.hydrate);
  const segments = useSegments();
  const router = useRouter();
  const navigationState = useRootNavigationState();
  const scheme = useScheme();
  const c = useColors();
  const [fontsLoaded] = useFonts(FONT_ASSETS);

  // tailwind brand-* 클래스가 읽는 CSS 변수
  const themeVars = useMemo(() => vars({
    '--color-bg': toRgbChannels(c.bg),
    '--color-surface': toRgbChannels(c.surface),
    '--color-border': toRgbChannels(c.border),
    '--color-muted': toRgbChannels(c.muted),
    '--color-text': toRgbChannels(c.text),
    '--color-text2': toRgbChannels(c.text2),
    '--color-value': toRgbChannels(c.value),
  }), [c]);

  // 앱 시작: 리프레시 실패 핸들러 등록 후 세션 확인. 토큰이 있으면 캐시한 사용자로 바로 피드 화면에 들어가고 확인은 뒤에서 한다
  useEffect(() => {
    registerUnauthenticatedHandler(logout);
    hydrate();
    hydrateTheme();
    // 다시 활성화되면 곧 만료될 토큰을 미리 갱신한다(첫 요청이 401 → 갱신 → 재시도로 늘어지지 않게)
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') useAuthStore.getState().resume();
    });
    return () => sub.remove();
  }, []);

  // isAuthenticated 변경 시 라우트 분기 — navigationState.key 로 준비 여부 확인
  useEffect(() => {
    if (!navigationState?.key) return;
    if (isHydrating) return;
    const inAuthGroup = segments[0] === '(auth)';
    const atRoot = (segments as string[]).length === 0;
    // 약관 보기는 가입 2단계(로그인 전)에서도 연다
    const isPublicScreen = (segments[0] as string | undefined) === 'legal';

    if (!isAuthenticated && !inAuthGroup && !isPublicScreen) {
      router.replace('/(auth)/login');
    } else if (isAuthenticated && (inAuthGroup || atRoot)) {
      router.replace('/(tabs)/feed');
    }
  }, [navigationState?.key, isAuthenticated, isHydrating, segments]);

  // 글꼴이 로드되기 전에는 배경색만 그린다(시스템 글꼴로 한 번 그렸다가 바뀌는 깜빡임 방지)
  if (!fontsLoaded) return <View style={{ flex: 1, backgroundColor: c.bg }} />;

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <View style={[{ flex: 1, backgroundColor: c.bg }, themeVars]}>
        <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
        {/* 스택: 상세·설정·사용자 프로필에서 뒤로 가면 원래 화면(탭 상태 유지)으로 돌아간다 */}
        <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: c.bg } }}>
          {/* 짧은 페이드로 기록 중 점 구름 위에 요약 화면의 가루 레이어가 겹쳐 이어진다(전환 본체는 요약 화면 안) */}
          <Stack.Screen name="run-summary" options={{ animation: 'fade', animationDuration: MOTION.dustIn, gestureEnabled: false }} />
          {/* 러닝 상세는 앞 화면 위에 겹쳐 열고, 누른 카드 자리에서 올라오는 전환은 상세 화면 안에서 한다(R4) */}
          <Stack.Screen name="run/[id]" options={{ presentation: 'transparentModal', animation: 'none', contentStyle: { backgroundColor: 'transparent' } }} />
        </Stack>
        {isHydrating && (
          <View style={{ position: 'absolute', inset: 0 }}>
            <LoadingView />
          </View>
        )}
      </View>
    </GestureHandlerRootView>
  );
}
