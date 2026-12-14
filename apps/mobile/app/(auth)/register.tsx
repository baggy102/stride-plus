import { useState, useEffect, useMemo } from 'react';
import {
  View,
  Text,
  TextInput,
  Pressable,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
} from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuthStore } from '@/store/auth';
import { BackIcon, CheckIcon, ChevronIcon, EyeIcon } from '@/components/icons';
import { LEGAL_DOCS, type LegalKey } from '@/config/legal';
import { useColors } from '@/theme/useColors';
import { FONT } from '@/theme/fonts';
import type { Palette } from '@/theme/colors';

const EMAIL_PATTERN = /.+@.+\..+/;
// 약관 3종 동의 + 만 14세 이상 확인(위치정보법 제25조 — 만 14세 미만은 가입을 받지 않는다)
type AgreeKey = LegalKey | 'over14';
const NO_AGREEMENTS: Record<AgreeKey, boolean> = { over14: false, terms: false, privacy: false, location: false };
const ALL_AGREEMENTS: Record<AgreeKey, boolean> = { over14: true, terms: true, privacy: true, location: true };

// 고칠 입력이 1단계(정보 입력)에 있는 서버 오류 코드(apps/server auth.service.ts · auth/dto)
const STEP1_CODES = new Set([
  'banned_word',
  'Email already in use',
  'email must be an email',
  'username must be longer than or equal to 2 characters',
  'password must be longer than or equal to 8 characters',
]);

// 오류 → 화면 문구와 고칠 입력이 있는 단계. 문구는 스토어가 이미 한국어로 바꿔 둔다(src/api/errorText.ts)
function describeError(text: string, code: string | null): { text: string; step: 1 | 2 } {
  if (code === 'banned_word') return { text: '닉네임에 사용할 수 없는 단어가 있어요.', step: 1 };
  return { text, step: code && STEP1_CODES.has(code) ? 1 : 2 };
}

function Checkbox({ on, c }: { on: boolean; c: Palette }) {
  return (
    <View
      style={{
        width: 26, height: 26, borderRadius: 8, borderWidth: 2,
        borderColor: on ? c.accent : c.text2, backgroundColor: on ? c.accent : 'transparent',
        alignItems: 'center', justifyContent: 'center',
      }}
    >
      {on && <CheckIcon size={26} color={c.ink} />}
    </View>
  );
}

// 확정 UI S03 계정 만들기 — 1단계 정보 입력, 2단계 필수 약관 동의(캔버스 추가 화면 ①)
export default function RegisterScreen() {
  const c = useColors();
  const styles = useMemo(() => makeStyles(c), [c]);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [step, setStep] = useState<1 | 2>(1);
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [agreed, setAgreed] = useState(NO_AGREEMENTS);
  const { register, isLoading, error, errorCode, clearError } = useAuthStore();

  useEffect(() => () => { clearError(); }, []);

  const described = error ? describeError(error, errorCode) : null;
  // 1단계 입력 문제로 거절되면 1단계로 돌려보낸다
  useEffect(() => {
    if (described?.step === 1) setStep(1);
  }, [error]);

  const step1Valid = username.trim().length >= 2 && EMAIL_PATTERN.test(email) && password.length >= 8;
  const allAgreed = Object.values(agreed).every(Boolean);
  const toggle = (key: AgreeKey) => setAgreed((prev) => ({ ...prev, [key]: !prev[key] }));

  const goBack = () => {
    if (step === 2) setStep(1);
    else if (router.canGoBack()) router.back();
    else router.replace('/(auth)/login');
  };

  const submit = () => {
    if (!allAgreed || isLoading) return;
    register(username.trim(), email.trim(), password);
  };

  return (
    <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      <View style={[styles.header, { paddingTop: insets.top }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={step === 1 ? '로그인으로 돌아가기' : '정보 입력으로 돌아가기'}
          onPress={goBack}
          style={styles.iconBtn}
        >
          <BackIcon size={24} color={c.text} />
        </Pressable>
        <View style={styles.progress} accessibilityLabel={`${step}단계 / 2단계`}>
          <View style={styles.progressBars}>
            <View style={[styles.progressBar, styles.progressOn]} />
            <View style={[styles.progressBar, { backgroundColor: step === 2 ? c.value : c.surface2 }]} />
          </View>
        </View>
      </View>

      {step === 1 ? (
        <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
          <View style={styles.titleBlock}>
            <Text style={styles.title}>계정 만들기</Text>
            <Text style={styles.subtitle}>가입 정보를 입력해 주세요.</Text>
          </View>

          <View style={styles.field}>
            <Text style={styles.label}>닉네임</Text>
            <TextInput
              style={styles.input}
              accessibilityLabel="닉네임"
              autoCapitalize="none"
              autoCorrect={false}
              value={username}
              onChangeText={(text) => { setUsername(text); if (error) clearError(); }}
              editable={!isLoading}
            />
          </View>

          <View style={styles.field}>
            <Text style={styles.label}>이메일</Text>
            <TextInput
              style={styles.input}
              accessibilityLabel="이메일"
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
              value={email}
              onChangeText={(text) => { setEmail(text); if (error) clearError(); }}
              editable={!isLoading}
            />
          </View>

          <View style={styles.field}>
            <Text style={styles.label}>비밀번호</Text>
            <View style={[styles.input, styles.passwordRow]}>
              <TextInput
                style={styles.passwordInput}
                accessibilityLabel="비밀번호"
                secureTextEntry={!showPassword}
                autoCapitalize="none"
                value={password}
                onChangeText={setPassword}
                editable={!isLoading}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={showPassword ? '비밀번호 숨기기' : '비밀번호 보기'}
                onPress={() => setShowPassword((v) => !v)}
                style={styles.iconBtn}
              >
                <EyeIcon color={c.text2} />
              </Pressable>
            </View>
            <Text style={styles.hint}>8자 이상</Text>
          </View>

          {described?.step === 1 ? <Text style={styles.error}>{described.text}</Text> : null}
        </ScrollView>
      ) : (
        <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
          <View style={styles.titleBlock}>
            <Text style={styles.title}>약관에 동의해 주세요</Text>
            <Text style={styles.subtitle}>가입하려면 필수 항목 4개를 모두 체크해야 해요.</Text>
          </View>

          <Pressable
            accessibilityRole="checkbox"
            accessibilityState={{ checked: allAgreed }}
            onPress={() => setAgreed(allAgreed ? NO_AGREEMENTS : ALL_AGREEMENTS)}
            style={styles.allCard}
          >
            <Checkbox on={allAgreed} c={c} />
            <Text style={styles.allLabel}>전체 동의</Text>
          </Pressable>

          <View>
            <View style={styles.agreeRow}>
              <Pressable
                accessibilityRole="checkbox"
                accessibilityState={{ checked: agreed.over14 }}
                accessibilityLabel="[필수] 만 14세 이상이에요"
                onPress={() => toggle('over14')}
                style={styles.agreeToggle}
              >
                <Checkbox on={agreed.over14} c={c} />
                <View style={{ flex: 1 }}>
                  <Text style={styles.agreeLabel}>
                    <Text style={styles.required}>[필수]</Text> 만 14세 이상이에요
                  </Text>
                  <Text style={styles.agreeSub}>만 14세 미만은 가입할 수 없어요</Text>
                </View>
              </Pressable>
            </View>
            {LEGAL_DOCS.map((doc) => (
              <View key={doc.key} style={styles.agreeRow}>
                <Pressable
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: agreed[doc.key] }}
                  accessibilityLabel={`[필수] ${doc.label}`}
                  onPress={() => toggle(doc.key)}
                  style={styles.agreeToggle}
                >
                  <Checkbox on={agreed[doc.key]} c={c} />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.agreeLabel}>
                      <Text style={styles.required}>[필수]</Text> {doc.label}
                    </Text>
                    <Text style={styles.agreeSub}>{doc.sub}</Text>
                  </View>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${doc.label} 보기`}
                  onPress={() => router.push(`/legal/${doc.key}`)}
                  style={styles.viewBtn}
                >
                  <ChevronIcon color={c.text2} />
                </Pressable>
              </View>
            ))}
          </View>

          {described?.step === 2 ? <Text style={styles.error}>{described.text}</Text> : null}
        </ScrollView>
      )}

      <View style={[styles.footer, { paddingBottom: insets.bottom + 16 }]}>
        {step === 1 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: !step1Valid }}
            disabled={!step1Valid}
            onPress={() => { clearError(); setStep(2); }}
            style={[styles.button, !step1Valid && styles.buttonDisabled]}
          >
            <Text style={[styles.buttonText, !step1Valid && styles.buttonTextDisabled]}>다음</Text>
          </Pressable>
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: !allAgreed || isLoading }}
            disabled={!allAgreed || isLoading}
            onPress={submit}
            style={[styles.button, !allAgreed && styles.buttonDisabled]}
          >
            {isLoading ? (
              <ActivityIndicator color={c.ink} />
            ) : (
              <Text style={[styles.buttonText, !allAgreed && styles.buttonTextDisabled]}>가입하기</Text>
            )}
          </Pressable>
        )}
      </View>
    </KeyboardAvoidingView>
  );
}

const makeStyles = (c: Palette) => StyleSheet.create({
  root: { flex: 1, backgroundColor: c.bg },
  header: { paddingHorizontal: 8, minHeight: 56, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  iconBtn: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  progress: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingRight: 16 },
  progressBars: { flexDirection: 'row', gap: 4 },
  progressBar: { width: 20, height: 4, borderRadius: 2 },
  // 팔레트 토큰 이름이 value라 인라인 { color: c.value }는 reanimated 플러그인이 shared value로 오인해 경고한다 → StyleSheet로
  progressOn: { backgroundColor: c.value },
  body: { paddingHorizontal: 24, paddingTop: 17, paddingBottom: 24, gap: 24 },
  titleBlock: { gap: 6 },
  title: { fontFamily: FONT.semibold, fontSize: 22, lineHeight: 30, color: c.text },
  subtitle: { fontFamily: FONT.regular, fontSize: 15, lineHeight: 22, color: c.text2 },
  field: { gap: 4 },
  label: { fontFamily: FONT.semibold, fontSize: 13, lineHeight: 18, color: c.text2 },
  input: {
    height: 54, paddingHorizontal: 14, borderRadius: 10, borderWidth: 1, borderColor: c.border,
    backgroundColor: c.input, color: c.text, fontFamily: FONT.regular, fontSize: 16,
  },
  passwordRow: { flexDirection: 'row', alignItems: 'center', paddingRight: 4 },
  passwordInput: { flex: 1, height: 52, color: c.text, fontFamily: FONT.regular, fontSize: 16 },
  hint: { fontFamily: FONT.regular, fontSize: 12, lineHeight: 16, color: c.text2 },
  error: { fontFamily: FONT.regular, fontSize: 13, lineHeight: 18, color: c.danger },
  allCard: {
    marginHorizontal: -8, height: 64, paddingHorizontal: 16, borderRadius: 16,
    backgroundColor: c.surface, borderWidth: 1, borderColor: c.border,
    flexDirection: 'row', alignItems: 'center', gap: 14,
  },
  allLabel: { fontFamily: FONT.semibold, fontSize: 16, lineHeight: 22, color: c.text },
  agreeRow: {
    marginHorizontal: -8, minHeight: 60, paddingLeft: 16, flexDirection: 'row', alignItems: 'center', gap: 4,
    borderBottomWidth: 1, borderBottomColor: c.border,
  },
  agreeToggle: { flex: 1, minHeight: 60, flexDirection: 'row', alignItems: 'center', gap: 14 },
  agreeLabel: { fontFamily: FONT.regular, fontSize: 15, lineHeight: 20, color: c.text },
  required: { fontFamily: FONT.semibold, color: c.value },
  agreeSub: { fontFamily: FONT.regular, fontSize: 12, lineHeight: 16, color: c.text2 },
  viewBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  footer: { paddingHorizontal: 24, paddingTop: 8, gap: 12 },
  button: { height: 54, borderRadius: 10, backgroundColor: c.accent, alignItems: 'center', justifyContent: 'center' },
  buttonDisabled: { backgroundColor: c.surface2 },
  buttonText: { fontFamily: FONT.semibold, fontSize: 16, color: c.ink },
  buttonTextDisabled: { color: c.muted },
});
