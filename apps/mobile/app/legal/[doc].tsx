import { useMemo } from 'react';
import { View, Text, Pressable, ScrollView, StyleSheet } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BackIcon } from '@/components/icons';
import { LEGAL_CONTENT, type LegalBlock, type LegalKey } from '@/legal/legalTexts';
import { splitBold } from '@/legal/inline';
import { useColors } from '@/theme/useColors';
import { FONT } from '@/theme/fonts';
import type { Palette } from '@/theme/colors';

// 약관 보기(C1). 가입 2단계와 설정에서 연다. 로그인 전에도 열린다(_layout의 인증 분기에서 제외).
// 원문은 docs/legal/*.md — 앱에 같이 들어가 오프라인에서도 열린다(scripts/gen-legal-texts.js)
export default function LegalScreen() {
  const c = useColors();
  const styles = useMemo(() => makeStyles(c), [c]);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { doc: key } = useLocalSearchParams<{ doc: string }>();
  const doc = key && key in LEGAL_CONTENT ? LEGAL_CONTENT[key as LegalKey] : null;

  const goBack = () => (router.canGoBack() ? router.back() : router.replace('/'));

  const inline = (text: string, style: object, key?: number) => (
    <Text key={key} style={style}>
      {splitBold(text).map((part, index) => (
        <Text key={index} style={part.bold ? styles.bold : undefined}>{part.text}</Text>
      ))}
    </Text>
  );

  const renderBlock = (block: LegalBlock, index: number) => {
    switch (block.t) {
      case 'h1':
        return null; // 제목은 머리에 따로 그린다
      case 'h2':
      case 'h3':
        return inline(block.text, block.t === 'h2' ? styles.h2 : styles.h3, index);
      case 'p':
        return inline(block.text, styles.p, index);
      case 'li':
        return (
          <View key={index} style={[styles.li, block.depth === 1 && styles.liNested]}>
            <Text style={styles.marker}>{block.marker === '•' ? (block.depth === 1 ? '–' : '•') : block.marker}</Text>
            {inline(block.text, styles.liText)}
          </View>
        );
      case 'table':
        // 좁은 화면에서는 표를 행마다 「머리: 값」 카드로 펼친다
        return (
          <View key={index} style={styles.table}>
            {block.rows.map((row, rowIndex) => (
              <View key={rowIndex} style={[styles.tableRow, rowIndex > 0 && styles.tableDivider]}>
                {row.map((cell, cellIndex) => (
                  <View key={cellIndex} style={styles.tableCell}>
                    <Text style={styles.tableHead}>{block.head[cellIndex] ?? ''}</Text>
                    {inline(cell, styles.tableValue)}
                  </View>
                ))}
              </View>
            ))}
          </View>
        );
      default:
        return null;
    }
  };

  return (
    <View style={styles.root}>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={[styles.header, { paddingTop: insets.top }]}>
        <Pressable accessibilityRole="button" accessibilityLabel="뒤로" onPress={goBack} style={styles.iconBtn}>
          <BackIcon size={24} color={c.text} />
        </Pressable>
      </View>
      <ScrollView contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + 32 }]}>
        {doc ? (
          <>
            <Text accessibilityRole="header" style={styles.title}>{doc.title}</Text>
            {doc.blocks.map(renderBlock)}
          </>
        ) : (
          <Text style={styles.p}>문서를 찾을 수 없어요.</Text>
        )}
      </ScrollView>
    </View>
  );
}

const makeStyles = (c: Palette) => StyleSheet.create({
  root: { flex: 1, backgroundColor: c.bg },
  header: { paddingHorizontal: 8, minHeight: 56, flexDirection: 'row', alignItems: 'center' },
  iconBtn: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  body: { paddingHorizontal: 20, paddingTop: 4, gap: 10 },
  title: { fontFamily: FONT.semibold, fontSize: 22, lineHeight: 30, color: c.text, marginBottom: 6 },
  h2: { fontFamily: FONT.semibold, fontSize: 17, lineHeight: 24, color: c.text, marginTop: 18 },
  h3: { fontFamily: FONT.semibold, fontSize: 15, lineHeight: 22, color: c.text, marginTop: 10 },
  p: { fontFamily: FONT.regular, fontSize: 15, lineHeight: 24, color: c.text },
  bold: { fontFamily: FONT.semibold },
  li: { flexDirection: 'row', gap: 8 },
  liNested: { paddingLeft: 18 },
  marker: { minWidth: 14, fontFamily: FONT.regular, fontSize: 15, lineHeight: 24, color: c.text2 },
  liText: { flex: 1, fontFamily: FONT.regular, fontSize: 15, lineHeight: 24, color: c.text },
  table: { borderRadius: 14, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface, overflow: 'hidden' },
  tableRow: { padding: 12, gap: 8 },
  tableDivider: { borderTopWidth: 1, borderTopColor: c.border },
  tableCell: { gap: 2 },
  tableHead: { fontFamily: FONT.semibold, fontSize: 12, lineHeight: 16, color: c.text2 },
  tableValue: { fontFamily: FONT.regular, fontSize: 14, lineHeight: 21, color: c.text },
});
