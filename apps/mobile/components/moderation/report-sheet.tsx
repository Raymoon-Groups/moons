import { Ionicons } from '@expo/vector-icons';
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { fontStyle } from '@/lib/font-style';
import {
  REPORT_REASONS,
  submitReport,
  type ReportTargetType,
} from '@/lib/moderation';
import { useTheme } from '@/lib/theme-context';

export function ReportSheet({
  visible,
  title,
  targetType,
  targetId,
  onClose,
  onSubmitted,
}: {
  visible: boolean;
  title: string;
  targetType: ReportTargetType;
  targetId: string;
  onClose: () => void;
  onSubmitted: () => void;
}) {
  const { colors, isDark } = useTheme();
  const [reason, setReason] = useState<string>(REPORT_REASONS[0].id);
  const [details, setDetails] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!visible) return;
    setReason(REPORT_REASONS[0].id);
    setDetails('');
    setError('');
    setLoading(false);
  }, [visible, targetId]);

  async function handleSubmit() {
    setLoading(true);
    setError('');
    try {
      await submitReport({ targetType, targetId, reason, details });
      onSubmitted();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not submit report');
    } finally {
      setLoading(false);
    }
  }

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={loading ? undefined : onClose}>
        <Pressable
          style={[
            styles.sheet,
            {
              backgroundColor: isDark ? colors.surfaceElevated : '#F7F9FC',
              borderColor: colors.border,
              borderWidth: isDark ? 1 : 0,
            },
          ]}
          onPress={(e) => e.stopPropagation()}
        >
          <View style={[styles.handle, { backgroundColor: colors.border }]} />
          <Text style={[styles.title, { color: colors.heading }, fontStyle('bold')]}>{title}</Text>
          <Text style={[styles.hint, { color: colors.muted }, fontStyle('regular')]}>
            Our team reviews reports. The person you report is not told who submitted it.
          </Text>

          {REPORT_REASONS.map((item) => {
            const selected = reason === item.id;
            return (
              <Pressable
                key={item.id}
                onPress={() => setReason(item.id)}
                style={[
                  styles.reason,
                  {
                    backgroundColor: isDark ? colors.surface : '#FFFFFF',
                    borderColor: selected ? colors.blue : colors.border,
                  },
                ]}
              >
                <Ionicons
                  name={selected ? 'radio-button-on' : 'radio-button-off'}
                  size={18}
                  color={selected ? colors.blue : colors.muted}
                />
                <Text style={[{ color: colors.heading, fontSize: 15 }, fontStyle('medium')]}>
                  {item.label}
                </Text>
              </Pressable>
            );
          })}

          <TextInput
            value={details}
            onChangeText={setDetails}
            placeholder="Optional details"
            placeholderTextColor={colors.muted}
            multiline
            maxLength={1000}
            style={[
              styles.details,
              {
                color: colors.heading,
                borderColor: colors.border,
                backgroundColor: isDark ? colors.surface : '#FFFFFF',
              },
              fontStyle('regular'),
            ]}
          />

          {error ? (
            <Text style={[{ color: colors.error, fontSize: 13, marginBottom: 8 }, fontStyle('medium')]}>
              {error}
            </Text>
          ) : null}

          <Pressable
            disabled={loading}
            onPress={() => void handleSubmit()}
            style={[styles.submit, { backgroundColor: colors.error, opacity: loading ? 0.7 : 1 }]}
          >
            {loading ? (
              <ActivityIndicator color="#fff" />
            ) : (
              <Text style={[{ color: '#fff', fontSize: 15 }, fontStyle('semibold')]}>Submit report</Text>
            )}
          </Pressable>
          <Pressable disabled={loading} onPress={onClose} style={styles.cancel}>
            <Text style={[{ color: colors.heading, fontSize: 15 }, fontStyle('semibold')]}>Cancel</Text>
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 38, 0.48)',
    justifyContent: 'flex-end',
  },
  sheet: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingTop: 10,
    paddingBottom: 28,
    paddingHorizontal: 16,
  },
  handle: {
    alignSelf: 'center',
    width: 40,
    height: 4,
    borderRadius: 2,
    marginBottom: 12,
  },
  title: { fontSize: 17, marginBottom: 6 },
  hint: { fontSize: 13, lineHeight: 18, marginBottom: 12 },
  reason: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 12,
    marginBottom: 8,
  },
  details: {
    minHeight: 72,
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
    textAlignVertical: 'top',
    marginTop: 4,
    marginBottom: 10,
  },
  submit: {
    height: 48,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancel: {
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
  },
});
