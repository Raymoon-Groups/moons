import { Ionicons } from '@expo/vector-icons';
import { Image as ExpoImage } from 'expo-image';
import { router } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import type { FeedPost, PostCommentItem } from '@moons/shared';
import { storedToEditable } from '@moons/shared';
import { ConfirmModal } from '@/components/confirm-modal';
import { ReportSheet } from '@/components/moderation/report-sheet';
import { CommentOptionsSheet } from '@/components/feed/comment-options-sheet';
import { ForwardPostModal } from '@/components/feed/forward-post-modal';
import {
  FeedMediaCarousel,
  FeedMediaImage,
} from '@/components/feed/feed-media';
import { InlineFeedVideo } from '@/components/feed/inline-feed-video';
import { MediaViewer } from '@/components/feed/media-viewer';
import { PostCommentsSheet } from '@/components/feed/post-comments-sheet';
import { PostOptionsSheet } from '@/components/feed/post-options-sheet';
import { MentionSuggestions } from '@/components/mentions/mention-suggestions';
import { PostBody } from '@/components/post-body';
import { SuccessModal } from '@/components/success-modal';
import { ViewableAvatar } from '@/components/profile/protected-avatar-viewer';
import { resolveAssetUrl } from '@/lib/assets';
import { useAuth } from '@/lib/auth-context';
import { fontStyle } from '@/lib/font-style';
import { blockUser, type ReportTargetType } from '@/lib/moderation';
import { sendConnectionRequest } from '@/lib/network';
import { pickMessageDocument, pickMessageImage } from '@/lib/message-attachments';
import {
  addComment,
  deleteComment,
  deletePost,
  fetchComments,
  hideComment,
  likePost,
  type LocalMediaFile,
  unhideComment,
  unlikePost,
  updatePost,
} from '@/lib/posts';
import { sharePostNative, sharePostWhatsApp } from '@/lib/post-share';
import { useTheme } from '@/lib/theme-context';
import { useMentionComposer } from '@/lib/use-mention-composer';

type SuccessState = {
  title: string;
  message: string;
  icon?: keyof typeof Ionicons.glyphMap;
  /** Remove post from feed after the user dismisses the success dialog. */
  removePost?: boolean;
  hideAuthorId?: string;
};

function timeAgo(iso: string) {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  return new Date(iso).toLocaleDateString();
}

export function PostCard({
  post,
  isVisible = true,
  openCommentsOnMount = false,
  onChange,
  onRemove,
  onHideAuthor,
}: {
  post: FeedPost;
  isVisible?: boolean;
  /** When true (e.g. opened from a comment notification), open the comments sheet on mount. */
  openCommentsOnMount?: boolean;
  onChange: (next: FeedPost) => void;
  onRemove: (id: string) => void;
  onHideAuthor?: (userId: string) => void;
}) {
  const { user } = useAuth();
  const { colors, isDark } = useTheme();
  const { width } = useWindowDimensions();
  const cardGutter = 14;
  const cardPad = 16;
  /** Full-bleed media inside the card (card clips with overflow). */
  const mediaWidth = Math.max(0, width - cardGutter * 2);
  const [busy, setBusy] = useState(false);
  const [showComments, setShowComments] = useState(false);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [comments, setComments] = useState<PostCommentItem[]>(post.recentComments ?? []);
  const [commentText, setCommentText] = useState('');
  const [commentFile, setCommentFile] = useState<LocalMediaFile | null>(null);
  const [commentsAutoOpened, setCommentsAutoOpened] = useState(false);
  const [reportedCommentIds, setReportedCommentIds] = useState<Set<string>>(() => new Set());
  const [showForward, setShowForward] = useState(false);
  const [showOptions, setShowOptions] = useState(false);
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [sharedViewerIndex, setSharedViewerIndex] = useState<number | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [editText, setEditText] = useState(post.body);
  const [editSaving, setEditSaving] = useState(false);
  const editMention = useMentionComposer();
  const editMentionSuggestions = editMention.suggestionsFor(editText);
  const [success, setSuccess] = useState<SuccessState | null>(null);
  const [commentMenuTarget, setCommentMenuTarget] = useState<PostCommentItem | null>(null);
  const [confirm, setConfirm] = useState<
    | { type: 'delete-post' }
    | { type: 'delete-comment'; comment: PostCommentItem }
    | { type: 'block-user'; userId: string; name: string }
    | null
  >(null);
  const [reportTarget, setReportTarget] = useState<{
    targetType: ReportTargetType;
    targetId: string;
    title: string;
    commentId?: string;
  } | null>(null);
  const [confirmLoading, setConfirmLoading] = useState(false);
  const isMine = post.author.userId === user?.id;
  const isConnected =
    post.connectionStatus === 'ACCEPTED' || post.connectionStatus === 'SELF';
  const canConnect =
    !isMine &&
    (post.connectionStatus === 'NONE' ||
      post.connectionStatus === 'REJECTED' ||
      post.connectionStatus === 'CANCELLED');
  const showAuthorActions = !isMine && !isConnected;
  const avatar = resolveAssetUrl(post.author.avatarUrl);

  // FlatList can reuse this component instance for a different post — reset local UI state.
  useEffect(() => {
    setComments(post.recentComments ?? []);
    setCommentText('');
    setCommentFile(null);
    setShowComments(false);
    setCommentsAutoOpened(false);
    setReportedCommentIds(new Set());
    setShowForward(false);
    setShowOptions(false);
    setViewerIndex(null);
    setSharedViewerIndex(null);
    setEditOpen(false);
    setEditText(post.body);
    setSuccess(null);
    setCommentMenuTarget(null);
    setConfirm(null);
    setBusy(false);
    // Only when the row binds to a different post (list recycling).
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional post.id gate
  }, [post.id]);

  function openAuthorProfile(authorUserId: string) {
    if (user?.id && authorUserId === user.id) {
      router.push('/(tabs)/profile' as never);
      return;
    }
    router.push(`/network/${authorUserId}` as never);
  }
  const hairline = isDark ? colors.border : colors.borderSubtle;
  const mutedAction = colors.muted;
  const styles = useMemo(
    () =>
      StyleSheet.create({
        card: {
          marginHorizontal: cardGutter,
          marginBottom: 12,
          borderRadius: 18,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: hairline,
          backgroundColor: colors.surfaceElevated,
          overflow: 'hidden',
          shadowColor: '#14233f',
          shadowOffset: { width: 0, height: 4 },
          shadowOpacity: isDark ? 0.35 : 0.06,
          shadowRadius: 14,
          elevation: 2,
        },
        header: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 12,
          paddingHorizontal: cardPad,
          paddingTop: 14,
          paddingBottom: 12,
        },
        avatar: {
          width: 44,
          height: 44,
          borderRadius: 22,
          backgroundColor: isDark ? `${colors.blue}22` : `${colors.blue}12`,
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'hidden',
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: isDark ? `${colors.blue}35` : `${colors.blue}20`,
        },
        avatarImg: { width: 44, height: 44, borderRadius: 22 },
        nameRow: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 6,
        },
        name: {
          color: colors.heading,
          ...fontStyle('bold'),
          fontSize: 15,
          letterSpacing: -0.25,
        },
        headline: {
          color: colors.muted,
          fontSize: 12.5,
          marginTop: 2,
          lineHeight: 16,
        },
        time: {
          color: colors.silver,
          fontSize: 12,
          ...fontStyle('medium'),
        },
        timeDot: {
          color: colors.silver,
          fontSize: 12,
        },
        menuBtn: {
          width: 32,
          height: 32,
          borderRadius: 16,
          alignItems: 'center',
          justifyContent: 'center',
        },
        body: {
          color: colors.foreground,
          fontSize: 15,
          lineHeight: 23,
          paddingHorizontal: cardPad,
          paddingBottom: 14,
        },
        mediaWrap: {
          marginBottom: 0,
          overflow: 'hidden',
          backgroundColor: isDark ? colors.surface : colors.surfaceHover,
        },
        media: {
          width: mediaWidth,
          backgroundColor: isDark ? colors.surface : colors.surfaceHover,
        },
        counts: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          paddingHorizontal: cardPad,
          paddingTop: 12,
          paddingBottom: 4,
        },
        countLeft: { flexDirection: 'row', alignItems: 'center', gap: 6 },
        likeBadge: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 5,
          backgroundColor: isDark ? `${colors.blue}18` : `${colors.blue}0F`,
          paddingHorizontal: 8,
          paddingVertical: 4,
          borderRadius: 999,
        },
        countText: {
          color: mutedAction,
          fontSize: 12.5,
          ...fontStyle('medium'),
        },
        actions: {
          flexDirection: 'row',
          alignItems: 'center',
          borderTopWidth: StyleSheet.hairlineWidth,
          borderTopColor: hairline,
          marginTop: 8,
          paddingVertical: 4,
          paddingHorizontal: 6,
        },
        actionBtn: {
          flex: 1,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 6,
          paddingVertical: 11,
          borderRadius: 12,
        },
        actionBtnActive: {
          backgroundColor: isDark ? `${colors.blue}18` : `${colors.blue}0E`,
        },
        actionText: {
          color: mutedAction,
          ...fontStyle('semibold'),
          fontSize: 13,
        },
        liked: { color: colors.blue },
        connect: {
          borderWidth: 1,
          borderColor: colors.blue,
          backgroundColor: isDark ? `${colors.blue}18` : `${colors.blue}0C`,
          borderRadius: 999,
          paddingHorizontal: 12,
          paddingVertical: 6,
        },
        connectText: { color: colors.blue, fontSize: 12, ...fontStyle('bold') },
        authorActions: { flexDirection: 'row', alignItems: 'center', gap: 4 },
        sharedBox: {
          marginHorizontal: cardPad,
          marginBottom: 12,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: hairline,
          borderRadius: 14,
          padding: 12,
          backgroundColor: isDark ? colors.surface : `${colors.blue}06`,
        },
        sharedAvatar: {
          width: 28,
          height: 28,
          borderRadius: 14,
          backgroundColor: isDark ? `${colors.blue}22` : `${colors.blue}14`,
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'hidden',
        },
        sharedAvatarImg: { width: 28, height: 28, borderRadius: 14 },
        commentsWrap: {
          borderTopWidth: StyleSheet.hairlineWidth,
          borderTopColor: hairline,
          paddingHorizontal: 16,
          paddingBottom: 14,
          paddingTop: 4,
        },
        commentRow: { flexDirection: 'row', gap: 10, marginTop: 10 },
        commentBox: {
          flex: 1,
          backgroundColor: colors.surface,
          borderRadius: 12,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: hairline,
          paddingHorizontal: 12,
          paddingVertical: 10,
        },
        input: {
          flex: 1,
          borderWidth: 1,
          borderColor: hairline,
          borderRadius: 12,
          paddingHorizontal: 14,
          paddingVertical: 8,
          color: colors.heading,
          backgroundColor: colors.surface,
          fontSize: 14,
        },
        pad: { paddingHorizontal: cardPad },
      }),
    [cardGutter, cardPad, colors, hairline, isDark, mediaWidth, mutedAction],
  );

  async function toggleLike() {
    setBusy(true);
    try {
      onChange(post.likedByMe ? await unlikePost(post.id) : await likePost(post.id));
    } catch (err) {
      Alert.alert('Error', err instanceof Error ? err.message : 'Could not update like');
    } finally {
      setBusy(false);
    }
  }

  async function toggleComments() {
    if (showComments) {
      setShowComments(false);
      return;
    }
    setShowComments(true);
    setCommentsLoading(true);
    try {
      const data = await fetchComments(post.id);
      setComments(data.items);
    } catch (err) {
      Alert.alert('Error', err instanceof Error ? err.message : 'Could not load comments');
    } finally {
      setCommentsLoading(false);
    }
  }

  useEffect(() => {
    if (!openCommentsOnMount || commentsAutoOpened) return;
    setCommentsAutoOpened(true);
    setShowComments(true);
    setCommentsLoading(true);
    void fetchComments(post.id)
      .then((data) => setComments(data.items))
      .catch((err) =>
        Alert.alert('Error', err instanceof Error ? err.message : 'Could not load comments'),
      )
      .finally(() => setCommentsLoading(false));
  }, [openCommentsOnMount, commentsAutoOpened, post.id]);

  function openCommentMenu(c: PostCommentItem) {
    setCommentMenuTarget(c);
  }

  const commentMenuOptions = useMemo(() => {
    if (!commentMenuTarget) return [];
    const c = commentMenuTarget;
    const isHidden = Boolean(c.isHidden);
    const options: {
      key: string;
      label: string;
      subtitle?: string;
      icon: keyof typeof Ionicons.glyphMap;
      destructive?: boolean;
      onPress: () => void;
    }[] = [];

    if (isMine) {
      options.push({
        key: 'hide',
        label: isHidden ? 'Unhide comment' : 'Hide comment',
        subtitle: isHidden
          ? 'Make this comment visible to everyone again'
          : 'Hide for everyone until you unhide it',
        icon: isHidden ? 'eye-outline' : 'eye-off-outline',
        onPress: () => {
          void (async () => {
            try {
              const next = isHidden
                ? await unhideComment(post.id, c.id)
                : await hideComment(post.id, c.id);
              setComments((prev) => prev.map((x) => (x.id === next.id ? next : x)));
              onChange({
                ...post,
                commentCount: Math.max(
                  0,
                  post.commentCount + (isHidden ? 1 : -1),
                ),
              });
              if (!isHidden) {
                setSuccess({
                  title: 'Comment hidden',
                  message: 'This comment is no longer visible to anyone except you.',
                  icon: 'eye-off-outline',
                });
              } else {
                setSuccess({
                  title: 'Comment unhidden',
                  message: 'This comment is visible to everyone again.',
                  icon: 'eye-outline',
                });
              }
            } catch (err) {
              Alert.alert(
                'Error',
                err instanceof Error ? err.message : 'Could not update comment',
              );
            }
          })();
        },
      });
      options.push({
        key: 'delete',
        label: 'Delete comment',
        subtitle: 'Permanently remove this comment',
        icon: 'trash-outline',
        destructive: true,
        onPress: () => setConfirm({ type: 'delete-comment', comment: c }),
      });
    } else if (c.isMine) {
      options.push({
        key: 'delete',
        label: 'Delete comment',
        subtitle: 'Permanently remove your comment',
        icon: 'trash-outline',
        destructive: true,
        onPress: () => setConfirm({ type: 'delete-comment', comment: c }),
      });
    } else {
      options.push({
        key: 'report',
        label: 'Report comment',
        subtitle: 'Flag spam or inappropriate content',
        icon: 'flag-outline',
        destructive: true,
        onPress: () =>
          setReportTarget({
            targetType: 'COMMENT',
            targetId: c.id,
            title: 'Report comment',
            commentId: c.id,
          }),
      });
      options.push({
        key: 'block',
        label: 'Block user',
        subtitle: 'Hide this person and stop messages',
        icon: 'ban-outline',
        destructive: true,
        onPress: () =>
          setConfirm({
            type: 'block-user',
            userId: c.author.userId,
            name: c.author.fullName?.trim() || 'this person',
          }),
      });
    }
    return options;
  }, [commentMenuTarget, isMine, onChange, post]);

  async function handleConfirm() {
    if (!confirm) return;
    setConfirmLoading(true);
    try {
      if (confirm.type === 'delete-post') {
        await deletePost(post.id);
        setConfirm(null);
        setSuccess({
          title: 'Post deleted',
          message: 'Your post was deleted successfully.',
          icon: 'checkmark-circle-outline',
          removePost: true,
        });
      } else if (confirm.type === 'delete-comment') {
        const commentId = confirm.comment.id;
        const wasHidden = Boolean(confirm.comment.isHidden);
        await deleteComment(post.id, commentId);
        setComments((prev) => prev.filter((x) => x.id !== commentId));
        // Hidden comments already excluded from commentCount.
        onChange({
          ...post,
          commentCount: wasHidden
            ? post.commentCount
            : Math.max(0, post.commentCount - 1),
        });
        setConfirm(null);
        setSuccess({
          title: 'Comment deleted',
          message: 'The comment was removed successfully.',
          icon: 'checkmark-circle-outline',
        });
      } else if (confirm.type === 'block-user') {
        await blockUser(confirm.userId);
        setConfirm(null);
        setSuccess({
          title: 'User blocked',
          message: `${confirm.name} can no longer view your profile or message you. Their posts are hidden from your feed.`,
          icon: 'ban-outline',
          removePost: true,
          hideAuthorId: confirm.userId,
        });
      }
    } catch (err) {
      Alert.alert('Error', err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setConfirmLoading(false);
    }
  }

  async function submitComment(storedBody: string) {
    if (!storedBody.trim() && !commentFile) return;
    setBusy(true);
    try {
      const created = await addComment(post.id, storedBody.trim(), commentFile ?? undefined);
      setComments((prev) => [...prev, created]);
      setCommentText('');
      setCommentFile(null);
      onChange({ ...post, commentCount: post.commentCount + 1 });
    } catch (err) {
      Alert.alert('Error', err instanceof Error ? err.message : 'Could not comment');
    } finally {
      setBusy(false);
    }
  }

  function pickCommentAttachment() {
    Alert.alert('Attach file', undefined, [
      {
        text: 'Photo',
        onPress: () => {
          void pickMessageImage().then((result) => {
            if (!result) return;
            if ('error' in result) {
              Alert.alert(result.error.title, result.error.message);
              return;
            }
            setCommentFile({
              uri: result.file.uri,
              name: result.file.name,
              mimeType: result.file.mimeType ?? 'image/jpeg',
            });
          });
        },
      },
      {
        text: 'Document',
        onPress: () => {
          void pickMessageDocument().then((result) => {
            if (!result) return;
            if ('error' in result) {
              Alert.alert(result.error.title, result.error.message);
              return;
            }
            setCommentFile({
              uri: result.file.uri,
              name: result.file.name,
              mimeType: result.file.mimeType ?? 'application/octet-stream',
            });
          });
        },
      },
      { text: 'Cancel', style: 'cancel' },
    ]);
  }

  const original = post.originalPost && !('unavailable' in post.originalPost) ? post.originalPost : null;

  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <ViewableAvatar uri={avatar} name={post.author.fullName}>
          <View style={styles.avatar}>
            {avatar ? (
              <ExpoImage
                source={{ uri: avatar }}
                style={styles.avatarImg}
                contentFit="cover"
                transition={0}
                recyclingKey={`avatar-${post.id}`}
              />
            ) : (
              <Text style={{ color: colors.blue, ...fontStyle('bold'), fontSize: 16 }}>
                {(post.author.fullName?.[0] || '?').toUpperCase()}
              </Text>
            )}
          </View>
        </ViewableAvatar>
        <Pressable
          onPress={() => openAuthorProfile(post.author.userId)}
          style={{ flex: 1, minWidth: 0 }}
        >
          <View style={styles.nameRow}>
            <Text style={[styles.name, { flexShrink: 1 }]} numberOfLines={1}>
              {post.author.fullName || 'MoonsJob member'}
            </Text>
            <Text style={styles.timeDot}>·</Text>
            <Text style={styles.time}>{timeAgo(post.createdAt)}</Text>
          </View>
          {post.author.headline ? (
            <Text style={styles.headline} numberOfLines={1}>
              {post.author.headline}
            </Text>
          ) : null}
        </Pressable>
        {showAuthorActions ? (
          <View style={styles.authorActions}>
            {canConnect ? (
              <Pressable
                style={styles.connect}
                disabled={busy}
                onPress={async () => {
                  setBusy(true);
                  try {
                    await sendConnectionRequest(post.author.userId, undefined, {
                      fullName: post.author.fullName,
                    });
                    onChange({ ...post, connectionStatus: 'PENDING', connectionDirection: 'sent' });
                  } catch (err) {
                    Alert.alert('Error', err instanceof Error ? err.message : 'Could not connect');
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <Text style={styles.connectText}>Connect</Text>
              </Pressable>
            ) : post.connectionStatus === 'PENDING' ? (
              <View style={[styles.connect, { borderColor: colors.border }]}>
                <Text style={[styles.connectText, { color: colors.muted }]}>
                  {post.connectionDirection === 'received' ? 'Respond' : 'Pending'}
                </Text>
              </View>
            ) : null}
          </View>
        ) : null}
        <Pressable
          style={styles.menuBtn}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Post options"
          onPress={() => setShowOptions(true)}
        >
          <Ionicons name="ellipsis-horizontal" size={18} color={colors.muted} />
        </Pressable>
      </View>

      {post.body ? <PostBody value={post.body} style={styles.body} /> : null}
      {post.media.length > 0 ? (
        post.media.length === 1 ? (
          <View style={styles.mediaWrap}>
            {post.media[0].type === 'VIDEO' ? (
              resolveAssetUrl(post.media[0].url) ? (
                <InlineFeedVideo
                  key={resolveAssetUrl(post.media[0].url)!}
                  uri={resolveAssetUrl(post.media[0].url)!}
                  width={mediaWidth}
                  playing={isVisible && viewerIndex === null}
                  onPress={() => setViewerIndex(0)}
                />
              ) : null
            ) : (
              <FeedMediaImage
                key={resolveAssetUrl(post.media[0].url) ?? post.media[0].id}
                uri={resolveAssetUrl(post.media[0].url)}
                width={mediaWidth}
                onPress={() => setViewerIndex(0)}
              />
            )}
          </View>
        ) : (
          <View style={styles.mediaWrap}>
            <FeedMediaCarousel
              media={post.media}
              width={mediaWidth}
              isVisible={isVisible && viewerIndex === null}
              onOpenViewer={setViewerIndex}
              dotColor={colors.border}
              activeDotColor={colors.blue}
            />
          </View>
        )
      ) : null}

      {original ? (
        <Pressable
          style={styles.sharedBox}
          onPress={() => openAuthorProfile(original.author.userId)}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <View style={styles.sharedAvatar}>
              {resolveAssetUrl(original.author.avatarUrl) ? (
                <ExpoImage
                  source={{ uri: resolveAssetUrl(original.author.avatarUrl) ?? undefined }}
                  style={styles.sharedAvatarImg}
                  contentFit="cover"
                  transition={0}
                  recyclingKey={`shared-avatar-${original.id}`}
                />
              ) : (
                <Text style={{ color: colors.blue, fontSize: 11, ...fontStyle('bold') }}>
                  {(original.author.fullName?.[0] || '?').toUpperCase()}
                </Text>
              )}
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[styles.name, { fontSize: 13 }]} numberOfLines={1}>
                {original.author.fullName || 'MoonsJob member'}
              </Text>
              <Text style={styles.time}>Original · {timeAgo(original.createdAt)}</Text>
            </View>
          </View>
          {original.body ? (
            <PostBody
              value={original.body}
              style={[styles.body, { fontSize: 14, marginTop: 8, paddingHorizontal: 0, paddingBottom: 0 }]}
            />
          ) : null}
          {original.media.length > 0 ? (
            original.media[0].type === 'VIDEO' && resolveAssetUrl(original.media[0].url) ? (
              <InlineFeedVideo
                uri={resolveAssetUrl(original.media[0].url)!}
                width={mediaWidth - 32}
                playing={isVisible && sharedViewerIndex === null}
                style={{ marginTop: 10, borderRadius: 12 }}
                onPress={() => setSharedViewerIndex(0)}
              />
            ) : original.media[0].type !== 'VIDEO' ? (
              <View style={{ marginTop: 10 }}>
                <FeedMediaImage
                  uri={resolveAssetUrl(original.media[0].url)}
                  width={mediaWidth - 32}
                  borderRadius={12}
                  onPress={() => setSharedViewerIndex(0)}
                />
              </View>
            ) : null
          ) : null}
        </Pressable>
      ) : null}

      {post.likeCount > 0 || post.commentCount > 0 ? (
        <View style={styles.counts}>
          <View style={styles.countLeft}>
            {post.likeCount > 0 ? (
              <View style={styles.likeBadge}>
                <Ionicons name="heart" size={11} color={colors.blue} />
                <Text style={[styles.countText, { color: colors.blue }]}>
                  {post.likeCount}
                </Text>
              </View>
            ) : (
              <View />
            )}
          </View>
          {post.commentCount > 0 ? (
            <Pressable onPress={() => void toggleComments()} hitSlop={6}>
              <Text style={styles.countText}>
                {post.commentCount} {post.commentCount === 1 ? 'comment' : 'comments'}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      <PostOptionsSheet
        visible={showOptions}
        isMine={isMine}
        onClose={() => setShowOptions(false)}
        onShare={() => {
          void sharePostNative(post).catch(() =>
            Alert.alert('Could not share', 'Try again in a moment.'),
          );
        }}
        onWhatsApp={() => {
          void sharePostWhatsApp(post).catch(() =>
            Alert.alert('WhatsApp', 'Could not open WhatsApp. Is it installed?'),
          );
        }}
        onSendToConnection={() => setShowForward(true)}
        onEdit={
          isMine
            ? () => {
                const editable = storedToEditable(post.body);
                setEditText(editable.text);
                editMention.resetMentions(editable.mentions);
                setEditOpen(true);
              }
            : undefined
        }
        onDelete={isMine ? () => setConfirm({ type: 'delete-post' }) : undefined}
        onReport={
          isMine
            ? undefined
            : () =>
                setReportTarget({
                  targetType: 'POST',
                  targetId: post.id,
                  title: 'Report post',
                })
        }
        onBlock={
          isMine
            ? undefined
            : () =>
                setConfirm({
                  type: 'block-user',
                  userId: post.author.userId,
                  name: post.author.fullName?.trim() || 'this person',
                })
        }
      />

      <ForwardPostModal
        visible={showForward}
        post={post}
        onClose={() => setShowForward(false)}
      />

      <MediaViewer
        visible={viewerIndex !== null}
        media={post.media}
        initialIndex={viewerIndex ?? 0}
        caption={post.body}
        authorName={post.author.fullName || 'MoonsJob member'}
        timeLabel={timeAgo(post.createdAt)}
        liked={post.likedByMe}
        likeCount={post.likeCount}
        commentCount={post.commentCount}
        likeDisabled={busy}
        onLike={() => void toggleLike()}
        onComment={() => {
          setViewerIndex(null);
          void toggleComments();
        }}
        onShare={() => {
          setViewerIndex(null);
          setShowForward(true);
        }}
        onClose={() => setViewerIndex(null)}
      />

      {original ? (
        <MediaViewer
          visible={sharedViewerIndex !== null}
          media={original.media}
          initialIndex={sharedViewerIndex ?? 0}
          caption={original.body}
          authorName={original.author.fullName || 'MoonsJob member'}
          timeLabel={timeAgo(original.createdAt)}
          liked={post.likedByMe}
          likeCount={post.likeCount}
          commentCount={post.commentCount}
          likeDisabled={busy}
          onLike={() => void toggleLike()}
          onComment={() => {
            setSharedViewerIndex(null);
            void toggleComments();
          }}
          onShare={() => {
            setSharedViewerIndex(null);
            setShowForward(true);
          }}
          onClose={() => setSharedViewerIndex(null)}
        />
      ) : null}

      <Modal visible={editOpen} transparent animationType="fade" onRequestClose={() => setEditOpen(false)}>
        <View
          style={{
            flex: 1,
            backgroundColor: 'rgba(0,0,0,0.45)',
            justifyContent: 'center',
            padding: 20,
          }}
        >
          <View
            style={{
              backgroundColor: colors.surfaceElevated,
              borderRadius: 16,
              padding: 16,
              borderWidth: 1,
              borderColor: colors.border,
            }}
          >
            <Text style={{ color: colors.heading, ...fontStyle('bold'), fontSize: 16, marginBottom: 10 }}>
              Edit post
            </Text>
            <TextInput
              value={editText}
              onChangeText={(text) => {
                setEditText(text);
                editMention.setCaret(text.length);
                editMention.syncMentionsFromText(text);
                editMention.ensureLoaded();
              }}
              onSelectionChange={(e) => editMention.setCaret(e.nativeEvent.selection.end)}
              multiline
              placeholder="Use @ to mention someone in your network"
              placeholderTextColor={colors.muted}
              style={{
                minHeight: 120,
                borderWidth: 1,
                borderColor: colors.border,
                borderRadius: 12,
                padding: 12,
                color: colors.heading,
                textAlignVertical: 'top',
                backgroundColor: colors.surface,
              }}
            />
            <MentionSuggestions
              people={editMentionSuggestions}
              onSelect={(person) => {
                const result = editMention.pickMention(editText, person);
                setEditText(result.text);
              }}
            />
            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 14 }}>
              <Pressable
                onPress={() => setEditOpen(false)}
                style={{ paddingHorizontal: 14, paddingVertical: 10 }}
              >
                <Text style={{ color: colors.muted, ...fontStyle('semibold') }}>Cancel</Text>
              </Pressable>
              <Pressable
                disabled={editSaving}
                onPress={() => {
                  setEditSaving(true);
                  void updatePost(post.id, editMention.toStored(editText))
                    .then((next) => {
                      onChange(next);
                      setEditOpen(false);
                      setSuccess({
                        title: 'Post updated',
                        message: 'Your changes were saved successfully.',
                        icon: 'checkmark-circle-outline',
                      });
                    })
                    .catch((err) =>
                      Alert.alert('Error', err instanceof Error ? err.message : 'Could not save'),
                    )
                    .finally(() => setEditSaving(false));
                }}
                style={{
                  backgroundColor: colors.blue,
                  borderRadius: 999,
                  paddingHorizontal: 16,
                  paddingVertical: 10,
                  opacity: editSaving ? 0.7 : 1,
                }}
              >
                <Text style={{ color: '#fff', ...fontStyle('semibold') }}>
                  {editSaving ? 'Saving…' : 'Save'}
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      <View style={styles.actions}>
        <Pressable
          style={[styles.actionBtn, post.likedByMe && styles.actionBtnActive]}
          disabled={busy}
          onPress={() => void toggleLike()}
        >
          <Ionicons
            name={post.likedByMe ? 'heart' : 'heart-outline'}
            size={18}
            color={post.likedByMe ? colors.blue : mutedAction}
          />
          <Text style={[styles.actionText, post.likedByMe && styles.liked]}>
            {post.likedByMe ? 'Liked' : 'Like'}
          </Text>
        </Pressable>
        <Pressable
          style={[styles.actionBtn, showComments && styles.actionBtnActive]}
          onPress={() => void toggleComments()}
          accessibilityRole="button"
          accessibilityState={{ expanded: showComments }}
        >
          <Ionicons
            name="chatbubble-outline"
            size={17}
            color={showComments ? colors.blue : mutedAction}
          />
          <Text style={[styles.actionText, showComments && styles.liked]}>Comment</Text>
        </Pressable>
        <Pressable
          style={styles.actionBtn}
          onPress={() => setShowForward(true)}
          accessibilityRole="button"
          accessibilityLabel="Forward post"
        >
          <Ionicons name="arrow-redo-outline" size={18} color={mutedAction} />
          <Text style={styles.actionText}>Forward</Text>
        </Pressable>
      </View>

      {showComments ? (
        <PostCommentsSheet
          visible={showComments}
          authorName={post.author.fullName || 'MoonsJob member'}
          comments={comments.filter((c) => !reportedCommentIds.has(c.id))}
          loading={commentsLoading}
          busy={busy}
          commentText={commentText}
          commentFile={commentFile}
          onChangeText={setCommentText}
          onClose={() => {
            setShowComments(false);
            setCommentText('');
            setCommentFile(null);
          }}
          onSubmit={(storedBody) => void submitComment(storedBody)}
          onPickAttachment={pickCommentAttachment}
          onClearFile={() => setCommentFile(null)}
          onCommentMenu={openCommentMenu}
          onUnhideComment={
            isMine
              ? (commentId) => {
                  void (async () => {
                    try {
                      const next = await unhideComment(post.id, commentId);
                      setComments((prev) => prev.map((x) => (x.id === next.id ? next : x)));
                      onChange({ ...post, commentCount: post.commentCount + 1 });
                      setSuccess({
                        title: 'Comment unhidden',
                        message: 'This comment is visible to everyone again.',
                        icon: 'eye-outline',
                      });
                    } catch (err) {
                      Alert.alert(
                        'Error',
                        err instanceof Error ? err.message : 'Could not unhide comment',
                      );
                    }
                  })();
                }
              : undefined
          }
        />
      ) : null}

      {/* Stacked above comment sheet so confirm / success always sit on top */}
      <CommentOptionsSheet
        visible={!!commentMenuTarget && commentMenuOptions.length > 0}
        options={commentMenuOptions}
        onClose={() => setCommentMenuTarget(null)}
      />

      <ConfirmModal
        visible={!!confirm}
        loading={confirmLoading}
        onCancel={() => {
          if (confirmLoading) return;
          setConfirm(null);
        }}
        onConfirm={() => void handleConfirm()}
        title={
          confirm?.type === 'delete-post'
            ? 'Delete this post?'
            : confirm?.type === 'delete-comment'
              ? 'Delete this comment?'
              : confirm?.type === 'block-user'
                ? `Block ${confirm.name}?`
                : 'Confirm'
        }
        message={
          confirm?.type === 'delete-post'
            ? 'This will permanently remove your post and its comments. This action cannot be undone.'
            : confirm?.type === 'delete-comment'
              ? 'This comment will be permanently removed. This action cannot be undone.'
              : confirm?.type === 'block-user'
                ? 'They will not be able to view your profile or message you, and their posts will be hidden. You can unblock them later in Settings.'
                : ''
        }
        confirmLabel={
          confirm?.type === 'block-user'
            ? 'Block user'
            : confirm?.type === 'delete-post'
              ? 'Delete post'
              : 'Delete comment'
        }
        cancelLabel="Keep"
        destructive
        icon={
          confirm?.type === 'block-user'
            ? 'ban-outline'
            : confirm?.type === 'delete-post'
              ? 'document-text-outline'
              : 'chatbubble-ellipses-outline'
        }
      />

      <ReportSheet
        visible={!!reportTarget}
        title={reportTarget?.title ?? 'Report'}
        targetType={reportTarget?.targetType ?? 'POST'}
        targetId={reportTarget?.targetId ?? post.id}
        onClose={() => setReportTarget(null)}
        onSubmitted={() => {
          const commentId = reportTarget?.commentId;
          const reportedPost = reportTarget?.targetType === 'POST';
          setReportTarget(null);
          if (commentId) {
            setReportedCommentIds((prev) => {
              const next = new Set(prev);
              next.add(commentId);
              return next;
            });
          }
          setSuccess({
            title: 'Report submitted',
            message: 'Thanks. We will review this report shortly.',
            icon: 'shield-checkmark-outline',
            removePost: reportedPost,
          });
        }}
      />

      <SuccessModal
        visible={!!success}
        onClose={() => {
          const shouldRemove = success?.removePost;
          const hideAuthorId = success?.hideAuthorId;
          setSuccess(null);
          if (hideAuthorId) {
            setComments((prev) => prev.filter((comment) => comment.author.userId !== hideAuthorId));
            if (hideAuthorId === post.author.userId) {
              if (onHideAuthor) onHideAuthor(hideAuthorId);
              else onRemove(post.id);
            }
          } else if (shouldRemove) {
            onRemove(post.id);
          }
        }}
        title={success?.title ?? 'Success'}
        message={success?.message ?? ''}
        primaryLabel="Got it"
        variant="success"
        icon={success?.icon ?? 'checkmark'}
      />
    </View>
  );
}

