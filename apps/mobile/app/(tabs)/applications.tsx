import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { ApplicationStatus } from '@moons/shared';
import { AppScreen } from '@/components/app-screen';
import { CompanyAvatar } from '@/components/company-avatar';
import { CoverNoteBlock, ScreeningAnswersList } from '@/components/jobs/screening-answers-list';
import { EmptyState } from '@/components/portal-ui';
import { StatusBadge } from '@/components/status-badge';
import { TabRefreshControl } from '@/components/tab-refresh-control';
import { ApiError, authFetch } from '@/lib/api';
import { displayFontStyle, fontStyle } from '@/lib/font-style';
import { formatEmploymentType } from '@/lib/format';
import { useNavChromeScrollProps } from '@/lib/nav-chrome';
import { useTheme } from '@/lib/theme-context';
import { useTabScreenPadding, useTabScreenTopPadding } from '@/lib/tab-screen-padding';
import { theme } from '@/lib/theme';
import type { ApplicationWithJob } from '@/lib/types';

type FilterKey = 'all' | 'active' | 'shortlisted' | 'rejected';

function formatAppliedDate(value: string) {
  return new Date(value).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function statusAccent(status: string, colors: { blue: string; info: string; success: string; error: string; muted: string }) {
  switch (status) {
    case ApplicationStatus.SUBMITTED:
      return colors.blue;
    case ApplicationStatus.VIEWED:
      return colors.info;
    case ApplicationStatus.SHORTLISTED:
      return colors.success;
    case ApplicationStatus.REJECTED:
      return colors.error;
    default:
      return colors.muted;
  }
}

export default function ApplicationsScreen() {
  const { colors, isDark } = useTheme();
  const bottomPadding = useTabScreenPadding();
  const topPadding = useTabScreenTopPadding();
  const navScroll = useNavChromeScrollProps();
  const [apps, setApps] = useState<ApplicationWithJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [withdrawingId, setWithdrawingId] = useState<string | null>(null);
  const [withdrawError, setWithdrawError] = useState('');
  const [filter, setFilter] = useState<FilterKey>('all');

  const styles = useMemo(
    () =>
      StyleSheet.create({
        center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
        list: { flex: 1 },
        listContent: {
          paddingHorizontal: theme.spacing.md,
          paddingBottom: bottomPadding,
          paddingTop: topPadding,
        },
        hero: { marginBottom: 18 },
        heroEyebrow: {
          fontSize: 11,
          letterSpacing: 1.4,
          textTransform: 'uppercase',
          color: colors.blue,
          marginBottom: 8,
          ...fontStyle('bold'),
        },
        heroTitle: {
          fontSize: 30,
          lineHeight: 36,
          color: colors.heading,
          ...displayFontStyle('bold'),
        },
        heroSubtitle: {
          marginTop: 8,
          fontSize: 14,
          lineHeight: 21,
          color: colors.muted,
          maxWidth: 320,
          ...fontStyle('regular'),
        },
        overview: {
          borderRadius: theme.radius.xl,
          borderWidth: 1,
          borderColor: isDark ? colors.border : 'rgba(74,127,212,0.14)',
          backgroundColor: isDark ? colors.surfaceElevated : colors.surfaceElevated,
          padding: 16,
          marginBottom: 16,
          ...theme.shadow.soft,
        },
        overviewTop: {
          flexDirection: 'row',
          alignItems: 'flex-end',
          justifyContent: 'space-between',
          marginBottom: 16,
        },
        overviewTotalLabel: {
          fontSize: 12,
          color: colors.muted,
          marginBottom: 4,
          ...fontStyle('medium'),
        },
        overviewTotalValue: {
          fontSize: 36,
          lineHeight: 40,
          color: colors.heading,
          ...displayFontStyle('bold'),
        },
        overviewHint: {
          fontSize: 12,
          color: colors.muted,
          textAlign: 'right',
          maxWidth: 140,
          lineHeight: 17,
          ...fontStyle('regular'),
        },
        pipeline: {
          flexDirection: 'row',
          borderRadius: theme.radius.lg,
          overflow: 'hidden',
          backgroundColor: isDark ? colors.surface : colors.background,
        },
        pipelineCell: {
          flex: 1,
          alignItems: 'center',
          paddingVertical: 12,
          paddingHorizontal: 4,
          gap: 4,
        },
        pipelineDivider: {
          width: StyleSheet.hairlineWidth,
          backgroundColor: colors.border,
        },
        pipelineValue: {
          fontSize: 18,
          color: colors.heading,
          ...fontStyle('bold'),
        },
        pipelineLabel: {
          fontSize: 10,
          letterSpacing: 0.3,
          color: colors.muted,
          ...fontStyle('medium'),
        },
        filters: {
          flexDirection: 'row',
          gap: 8,
          marginBottom: 14,
        },
        filterChip: {
          borderRadius: theme.radius.full,
          borderWidth: 1,
          paddingHorizontal: 14,
          paddingVertical: 8,
        },
        filterChipText: {
          fontSize: 13,
          ...fontStyle('semibold'),
        },
        sectionLabel: {
          fontSize: 12,
          letterSpacing: 0.6,
          textTransform: 'uppercase',
          color: colors.muted,
          marginBottom: 10,
          ...fontStyle('bold'),
        },
        card: {
          backgroundColor: colors.surfaceElevated,
          borderRadius: theme.radius.xl,
          borderWidth: 1,
          borderColor: colors.border,
          marginBottom: 14,
          overflow: 'hidden',
          ...theme.shadow.card,
        },
        cardInner: {
          flexDirection: 'row',
        },
        statusRail: {
          width: 4,
        },
        cardBody: {
          flex: 1,
          padding: 16,
        },
        topRow: {
          flexDirection: 'row',
          gap: 12,
          alignItems: 'flex-start',
        },
        titleBlock: { flex: 1, minWidth: 0 },
        jobTitle: {
          marginTop: 8,
          fontSize: 17,
          lineHeight: 23,
          color: colors.heading,
          ...fontStyle('bold'),
        },
        company: {
          marginTop: 3,
          fontSize: 14,
          color: colors.foreground,
          ...fontStyle('medium'),
        },
        metaRow: {
          flexDirection: 'row',
          flexWrap: 'wrap',
          gap: 10,
          marginTop: 12,
        },
        metaItem: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 5,
        },
        metaText: {
          fontSize: 12,
          color: colors.muted,
          ...fontStyle('medium'),
        },
        rejectNote: {
          marginTop: 12,
          borderRadius: theme.radius.md,
          borderWidth: 1,
          borderColor: 'rgba(248,113,113,0.28)',
          backgroundColor: colors.errorBg,
          paddingHorizontal: 12,
          paddingVertical: 10,
        },
        rejectNoteText: {
          fontSize: 13,
          lineHeight: 18,
          color: colors.error,
          ...fontStyle('regular'),
        },
        footer: {
          marginTop: 14,
          paddingTop: 12,
          borderTopWidth: StyleSheet.hairlineWidth,
          borderTopColor: colors.border,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
        },
        viewJob: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 4,
        },
        viewJobText: {
          fontSize: 13,
          color: colors.blue,
          ...fontStyle('semibold'),
        },
        withdrawText: {
          fontSize: 13,
          color: colors.error,
          ...fontStyle('semibold'),
        },
        emptyCta: {
          marginTop: 18,
          alignSelf: 'center',
          borderRadius: theme.radius.full,
          backgroundColor: colors.blue,
          paddingHorizontal: 20,
          paddingVertical: 12,
        },
        emptyCtaText: {
          color: '#fff',
          fontSize: 14,
          ...fontStyle('bold'),
        },
        withdrawError: {
          marginBottom: 12,
          borderRadius: theme.radius.md,
          borderWidth: 1,
          borderColor: 'rgba(248,113,113,0.28)',
          backgroundColor: colors.errorBg,
          paddingHorizontal: 12,
          paddingVertical: 10,
        },
        withdrawErrorText: {
          fontSize: 13,
          color: colors.error,
          ...fontStyle('medium'),
        },
      }),
    [colors, isDark, bottomPadding, topPadding],
  );

  const load = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    try {
      const data = await authFetch<ApplicationWithJob[]>('/applications/mine');
      setApps(data);
    } catch {
      setApps([]);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const stats = useMemo(() => {
    const countBy = (status: ApplicationStatus) =>
      apps.filter((a) => a.status === status).length;
    return {
      total: apps.length,
      submitted: countBy(ApplicationStatus.SUBMITTED),
      viewed: countBy(ApplicationStatus.VIEWED),
      shortlisted: countBy(ApplicationStatus.SHORTLISTED),
      rejected: countBy(ApplicationStatus.REJECTED),
      active:
        countBy(ApplicationStatus.SUBMITTED) + countBy(ApplicationStatus.VIEWED),
    };
  }, [apps]);

  const filtered = useMemo(() => {
    switch (filter) {
      case 'active':
        return apps.filter(
          (a) =>
            a.status === ApplicationStatus.SUBMITTED ||
            a.status === ApplicationStatus.VIEWED,
        );
      case 'shortlisted':
        return apps.filter((a) => a.status === ApplicationStatus.SHORTLISTED);
      case 'rejected':
        return apps.filter((a) => a.status === ApplicationStatus.REJECTED);
      default:
        return apps;
    }
  }, [apps, filter]);

  const filters: { key: FilterKey; label: string; count: number }[] = [
    { key: 'all', label: 'All', count: stats.total },
    { key: 'active', label: 'In review', count: stats.active },
    { key: 'shortlisted', label: 'Shortlisted', count: stats.shortlisted },
    { key: 'rejected', label: 'Closed', count: stats.rejected },
  ];

  async function performWithdraw(app: ApplicationWithJob) {
    setWithdrawError('');
    setWithdrawingId(app.id);
    try {
      await authFetch(`/applications/${app.id}`, { method: 'DELETE' });
      setApps((prev) => prev.filter((a) => a.id !== app.id));
    } catch (err) {
      setWithdrawError(
        err instanceof ApiError ? err.message : 'Could not withdraw this application. Try again.',
      );
    } finally {
      setWithdrawingId(null);
    }
  }

  function confirmWithdraw(app: ApplicationWithJob) {
    const title = 'Withdraw application?';
    const message = `Remove your application for ${app.job.title}? Recruiters will no longer see it.`;

    if (Platform.OS === 'web') {
      const ok =
        typeof window !== 'undefined' && window.confirm(`${title}\n\n${message}`);
      if (ok) void performWithdraw(app);
      return;
    }

    Alert.alert(title, message, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Withdraw',
        style: 'destructive',
        onPress: () => void performWithdraw(app),
      },
    ]);
  }

  if (loading) {
    return (
      <AppScreen>
        <View style={styles.center}>
          <ActivityIndicator size="large" color={colors.blue} />
        </View>
      </AppScreen>
    );
  }

  return (
    <AppScreen>
      <FlatList
        style={styles.list}
        data={filtered}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.listContent}
        {...navScroll}
        refreshControl={<TabRefreshControl refreshing={refreshing} onRefresh={() => load(true)} />}
        ListHeaderComponent={
          <>
            <View style={styles.hero}>
              <Text style={styles.heroEyebrow}>Career tracker</Text>
              <Text style={styles.heroTitle}>Your applications</Text>
              <Text style={styles.heroSubtitle}>
                Follow every role from submit to shortlist — updates land here first.
              </Text>
            </View>

            {apps.length > 0 ? (
              <>
                <View style={styles.overview}>
                  <View style={styles.overviewTop}>
                    <View>
                      <Text style={styles.overviewTotalLabel}>Total applications</Text>
                      <Text style={styles.overviewTotalValue}>{stats.total}</Text>
                    </View>
                    <Text style={styles.overviewHint}>
                      {stats.shortlisted > 0
                        ? `${stats.shortlisted} shortlisted so far`
                        : stats.active > 0
                          ? `${stats.active} currently in review`
                          : 'Keep applying to grow your pipeline'}
                    </Text>
                  </View>

                  <View style={styles.pipeline}>
                    {[
                      { label: 'Submitted', value: stats.submitted },
                      { label: 'Viewed', value: stats.viewed },
                      { label: 'Shortlist', value: stats.shortlisted },
                      { label: 'Rejected', value: stats.rejected },
                    ].map((item, index) => (
                      <View key={item.label} style={{ flex: 1, flexDirection: 'row' }}>
                        {index > 0 ? <View style={styles.pipelineDivider} /> : null}
                        <View style={styles.pipelineCell}>
                          <Text style={styles.pipelineValue}>{item.value}</Text>
                          <Text style={styles.pipelineLabel}>{item.label}</Text>
                        </View>
                      </View>
                    ))}
                  </View>
                </View>

                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.filters}
                >
                  {filters.map((item) => {
                    const active = filter === item.key;
                    return (
                      <Pressable
                        key={item.key}
                        onPress={() => setFilter(item.key)}
                        style={[
                          styles.filterChip,
                          {
                            borderColor: active ? colors.blue : colors.border,
                            backgroundColor: active
                              ? isDark
                                ? 'rgba(126,176,255,0.14)'
                                : 'rgba(74,127,212,0.1)'
                              : colors.surfaceElevated,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.filterChipText,
                            { color: active ? colors.blue : colors.muted },
                          ]}
                        >
                          {item.label}
                          {item.count > 0 ? ` · ${item.count}` : ''}
                        </Text>
                      </Pressable>
                    );
                  })}
                </ScrollView>

                <Text style={styles.sectionLabel}>
                  {filter === 'all'
                    ? 'Recent activity'
                    : filter === 'active'
                      ? 'In review'
                      : filter === 'shortlisted'
                        ? 'Shortlisted'
                        : 'Closed'}
                </Text>
                {withdrawError ? (
                  <View style={styles.withdrawError}>
                    <Text style={styles.withdrawErrorText}>{withdrawError}</Text>
                  </View>
                ) : null}
              </>
            ) : null}
          </>
        }
        ListEmptyComponent={
          <View>
            <EmptyState
              icon="briefcase-outline"
              title={apps.length === 0 ? 'No applications yet' : 'Nothing in this filter'}
              message={
                apps.length === 0
                  ? 'When you apply to roles, they’ll show up here with live status from recruiters.'
                  : 'Try another filter or browse open jobs to keep your pipeline moving.'
              }
            />
            <Pressable
              onPress={() => router.push('/(tabs)/jobs' as never)}
              style={styles.emptyCta}
            >
              <Text style={styles.emptyCtaText}>Browse jobs</Text>
            </Pressable>
          </View>
        }
        renderItem={({ item }) => {
          const canWithdraw =
            item.status === ApplicationStatus.SUBMITTED ||
            item.status === ApplicationStatus.VIEWED;
          const accent = statusAccent(item.status, colors);
          const locationLine = [
            item.job.location,
            formatEmploymentType(item.job.employmentType),
          ]
            .filter(Boolean)
            .join(' · ');

          return (
            <View style={styles.card}>
              <View style={styles.cardInner}>
                <View style={[styles.statusRail, { backgroundColor: accent }]} />
                <View style={styles.cardBody}>
                  <Pressable
                    onPress={() => router.push(`/job/${item.jobId}`)}
                    style={({ pressed }) => [styles.topRow, pressed && { opacity: 0.92 }]}
                  >
                    <CompanyAvatar name={item.job.companyName} size={48} />
                    <View style={styles.titleBlock}>
                      <StatusBadge status={item.status} />
                      <Text style={styles.jobTitle} numberOfLines={2}>
                        {item.job.title}
                      </Text>
                      <Text style={styles.company} numberOfLines={1}>
                        {item.job.companyName}
                      </Text>
                    </View>
                  </Pressable>

                  <View style={styles.metaRow}>
                    {locationLine ? (
                      <View style={styles.metaItem}>
                        <Ionicons name="location-outline" size={13} color={colors.muted} />
                        <Text style={styles.metaText} numberOfLines={1}>
                          {locationLine}
                        </Text>
                      </View>
                    ) : null}
                    <View style={styles.metaItem}>
                      <Ionicons name="calendar-outline" size={13} color={colors.muted} />
                      <Text style={styles.metaText}>Applied {formatAppliedDate(item.createdAt)}</Text>
                    </View>
                  </View>

                  {item.status === ApplicationStatus.REJECTED && item.rejectionReason ? (
                    <View style={styles.rejectNote}>
                      <Text style={styles.rejectNoteText}>
                        Recruiter note: {item.rejectionReason}
                      </Text>
                    </View>
                  ) : null}

                  {item.coverNote ? (
                    <CoverNoteBlock note={item.coverNote} style={{ marginTop: 12 }} />
                  ) : null}
                  <ScreeningAnswersList
                    questions={item.job.screeningQuestions}
                    answers={item.screeningAnswers}
                    style={{ marginTop: 12 }}
                  />

                  <View style={styles.footer}>
                    <Pressable
                      onPress={() => router.push(`/job/${item.jobId}`)}
                      style={styles.viewJob}
                      hitSlop={8}
                    >
                      <Text style={styles.viewJobText}>View role</Text>
                      <Ionicons name="arrow-forward" size={14} color={colors.blue} />
                    </Pressable>
                    {canWithdraw ? (
                      <Pressable
                        onPress={() => confirmWithdraw(item)}
                        disabled={withdrawingId === item.id}
                        hitSlop={10}
                        accessibilityRole="button"
                        accessibilityLabel="Withdraw application"
                      >
                        <Text style={styles.withdrawText}>
                          {withdrawingId === item.id ? 'Withdrawing…' : 'Withdraw'}
                        </Text>
                      </Pressable>
                    ) : (
                      <View />
                    )}
                  </View>
                </View>
              </View>
            </View>
          );
        }}
      />
    </AppScreen>
  );
}
