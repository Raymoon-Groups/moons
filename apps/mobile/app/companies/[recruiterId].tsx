import { router, useLocalSearchParams, useNavigation } from 'expo-router';
import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { AppScreen } from '@/components/app-screen';
import { CompanyDetailView } from '@/components/companies/company-detail-view';
import { ReportSheet } from '@/components/moderation/report-sheet';
import { EmptyState } from '@/components/portal-ui';
import { apiFetch } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import { fontStyle } from '@/lib/font-style';
import { blockUser } from '@/lib/moderation';
import { useTabScreenPadding } from '@/lib/tab-screen-padding';
import { useTheme } from '@/lib/theme-context';
import { theme } from '@/lib/theme';
import type { PublicCompanyProfile } from '@/lib/types';

export default function CompanyDetailScreen() {
  const { recruiterId } = useLocalSearchParams<{ recruiterId: string }>();
  const navigation = useNavigation();
  const { user } = useAuth();
  const { colors, isDark } = useTheme();
  const [showReport, setShowReport] = useState(false);
  /** Clears the floating bottom tab bar so Open positions is fully scrollable. */
  const bottomPadding = useTabScreenPadding(24);
  const [company, setCompany] = useState<PublicCompanyProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');

  const styles = useMemo(
    () =>
      StyleSheet.create({
        center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
        list: { flex: 1 },
        safetyBtn: {
          flex: 1,
          alignItems: 'center',
          justifyContent: 'center',
          borderWidth: 1,
          borderRadius: theme.radius.lg,
          paddingVertical: 12,
        },
        container: {
          paddingHorizontal: theme.spacing.md,
          paddingTop: theme.spacing.sm,
          paddingBottom: bottomPadding,
        },
        loadingText: { marginTop: 12, color: colors.muted, ...fontStyle('medium') },
      }),
    [bottomPadding, colors],
  );

  async function load(isRefresh = false) {
    if (!recruiterId) return;
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    setError('');
    try {
      const data = await apiFetch<PublicCompanyProfile>(`/profiles/companies/${recruiterId}`);
      setCompany(data);
    } catch (err) {
      setCompany(null);
      setError(err instanceof Error ? err.message : 'Company not found');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }

  useEffect(() => {
    void load();
  }, [recruiterId]);

  useLayoutEffect(() => {
    navigation.setOptions({
      title: company?.companyName?.trim() || 'Company',
      headerStyle: {
        backgroundColor: isDark ? colors.surfaceElevated : '#ffffff',
      },
    });
  }, [navigation, company?.companyName, colors.surfaceElevated, isDark]);

  if (loading && !company) {
    return (
      <AppScreen>
        <View style={styles.center}>
          <ActivityIndicator size="large" color={colors.blue} />
          <Text style={styles.loadingText}>Loading company…</Text>
        </View>
      </AppScreen>
    );
  }

  if (!company) {
    return (
      <AppScreen>
        <View style={[styles.container, { flex: 1, justifyContent: 'center' }]}>
          <EmptyState
            icon="business-outline"
            title="Company not found"
            message={error || 'This employer profile is unavailable or may have been removed.'}
          />
        </View>
      </AppScreen>
    );
  }

  return (
    <AppScreen>
      <ScrollView
        style={[styles.list, { backgroundColor: isDark ? colors.background : '#ffffff' }]}
        contentContainerStyle={styles.container}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void load(true)}
            tintColor={colors.blue}
          />
        }
      >
        <CompanyDetailView company={company} />
        {user && user.id !== company.recruiterId ? (
          <View style={{ flexDirection: 'row', gap: 10, marginTop: 8 }}>
            <Pressable
              onPress={() => setShowReport(true)}
              style={[styles.safetyBtn, { borderColor: colors.border, backgroundColor: colors.surfaceElevated }]}
            >
              <Text style={[{ color: colors.heading }, fontStyle('semibold')]}>Report</Text>
            </Pressable>
            <Pressable
              onPress={() => {
                const name = company.companyName?.trim() || 'this employer';
                Alert.alert(
                  `Block ${name}?`,
                  'They will not be able to view your profile or message you. You can unblock them later in Settings.',
                  [
                    { text: 'Cancel', style: 'cancel' },
                    {
                      text: 'Block',
                      style: 'destructive',
                      onPress: () => {
                        void (async () => {
                          try {
                            await blockUser(company.recruiterId);
                            router.back();
                          } catch (err) {
                            Alert.alert(
                              'Error',
                              err instanceof Error ? err.message : 'Could not block this employer',
                            );
                          }
                        })();
                      },
                    },
                  ],
                );
              }}
              style={[styles.safetyBtn, { borderColor: colors.border, backgroundColor: colors.surfaceElevated }]}
            >
              <Text style={[{ color: colors.error }, fontStyle('semibold')]}>Block</Text>
            </Pressable>
          </View>
        ) : null}
      </ScrollView>
      <ReportSheet
        visible={showReport}
        title="Report employer"
        targetType="USER"
        targetId={company.recruiterId}
        onClose={() => setShowReport(false)}
        onSubmitted={() => {
          setShowReport(false);
          Alert.alert('Report submitted', 'Thanks. We will review this employer shortly.');
        }}
      />
    </AppScreen>
  );
}
