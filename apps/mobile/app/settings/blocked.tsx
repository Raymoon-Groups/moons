import { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useFocusEffect } from 'expo-router';
import { resolveAvatarUrl } from '@/lib/assets';
import { fontStyle } from '@/lib/font-style';
import { fetchBlockedUsers, unblockUser, type BlockedUserItem } from '@/lib/moderation';
import { useTabScreenPadding } from '@/lib/tab-screen-padding';
import { useTheme } from '@/lib/theme-context';
import { theme } from '@/lib/theme';
import { Image } from 'expo-image';

export default function BlockedUsersScreen() {
  const { colors } = useTheme();
  const bottomPadding = useTabScreenPadding(24);
  const [items, setItems] = useState<BlockedUserItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const next = await fetchBlockedUsers();
      setItems(next.items);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load blocked users');
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  function confirmUnblock(item: BlockedUserItem) {
    const name = item.fullName?.trim() || 'this person';
    Alert.alert('Unblock', `Unblock ${name}? They will be able to see your profile and message you again if you reconnect.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Unblock',
        onPress: () => {
          void (async () => {
            setBusyId(item.userId);
            try {
              await unblockUser(item.userId);
              setItems((prev) => prev.filter((row) => row.userId !== item.userId));
            } catch (err) {
              Alert.alert('Error', err instanceof Error ? err.message : 'Could not unblock');
            } finally {
              setBusyId(null);
            }
          })();
        },
      },
    ]);
  }

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.background }}
      contentContainerStyle={[styles.container, { paddingBottom: bottomPadding }]}
    >
      <Text style={[{ color: colors.muted, fontSize: 14, lineHeight: 20, marginBottom: 14 }, fontStyle('regular')]}>
        Blocked people cannot view your profile, message you, or appear in your feed.
      </Text>

      {loading ? <ActivityIndicator color={colors.blue} /> : null}
      {error ? (
        <Text style={[{ color: colors.error, marginBottom: 12 }, fontStyle('medium')]}>{error}</Text>
      ) : null}

      {!loading && items.length === 0 && !error ? (
        <View style={[styles.card, { backgroundColor: colors.surfaceElevated, borderColor: colors.border }]}>
          <Text style={[{ color: colors.heading, fontSize: 16 }, fontStyle('bold')]}>No blocked users</Text>
          <Text style={[{ color: colors.muted, marginTop: 6, fontSize: 13, lineHeight: 18 }, fontStyle('regular')]}>
            You can block someone from their profile, a post, a comment, or a message thread.
          </Text>
        </View>
      ) : null}

      {items.map((item) => {
        const name = item.fullName?.trim() || 'MoonsJob member';
        const avatar = resolveAvatarUrl(item.avatarUrl);
        return (
          <View
            key={item.userId}
            style={[styles.card, styles.row, { backgroundColor: colors.surfaceElevated, borderColor: colors.border }]}
          >
            <View style={[styles.avatar, { backgroundColor: `${colors.blue}14` }]}>
              {avatar ? (
                <Image source={{ uri: avatar }} style={styles.avatarImg} contentFit="cover" />
              ) : (
                <Text style={[{ color: colors.blue }, fontStyle('bold')]}>{name.charAt(0).toUpperCase()}</Text>
              )}
            </View>
            <Text style={[{ flex: 1, color: colors.heading, fontSize: 15 }, fontStyle('semibold')]} numberOfLines={1}>
              {name}
            </Text>
            <Pressable disabled={busyId === item.userId} onPress={() => confirmUnblock(item)}>
              <Text style={[{ color: colors.blue, fontSize: 14 }, fontStyle('semibold')]}>
                {busyId === item.userId ? '…' : 'Unblock'}
              </Text>
            </Pressable>
          </View>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: theme.spacing.md },
  card: {
    borderRadius: theme.radius.lg,
    borderWidth: 1,
    padding: theme.spacing.md,
    marginBottom: 12,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  avatar: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  avatarImg: { width: '100%', height: '100%' },
});
