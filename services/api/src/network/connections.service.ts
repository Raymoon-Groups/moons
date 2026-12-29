import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConnectionStatus, NotificationType } from '@prisma/client';
import { NotificationsService } from '../notifications/notifications.service';
import { MessagesService } from '../messages/messages.service';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { SendConnectionDto } from './dto/send-connection.dto';
import {
  connectionWhereEither,
  publicDisplayName,
  publicHeadline,
  ProfileWithUser,
} from './network.utils';

const DAILY_REQUEST_LIMIT = 15;
const HOURLY_REQUEST_LIMIT = 8;

const CONNECTION_STATUS_PRIORITY: Record<ConnectionStatus, number> = {
  [ConnectionStatus.ACCEPTED]: 4,
  [ConnectionStatus.PENDING]: 3,
  [ConnectionStatus.REJECTED]: 2,
  [ConnectionStatus.CANCELLED]: 1,
};

@Injectable()
export class ConnectionsService {
  constructor(
    private prisma: PrismaService,
    private notifications: NotificationsService,
    private messages: MessagesService,
    private redis: RedisService,
  ) {}

  private async assertNotBlocked(userA: string, userB: string) {
    const block = await this.prisma.userBlock.findFirst({
      where: {
        OR: [
          { blockerId: userA, blockedId: userB },
          { blockerId: userB, blockedId: userA },
        ],
      },
    });
    if (block) {
      throw new ForbiddenException('You cannot connect with this user');
    }
  }

  private async enforceRateLimit(userId: string) {
    const dayKey = `network:requests:${userId}:${new Date().toISOString().slice(0, 10)}`;
    const hourKey = `network:requests:hour:${userId}:${new Date().toISOString().slice(0, 13)}`;

    const [dayCount, hourCount] = await Promise.all([
      this.redis.incr(dayKey),
      this.redis.incr(hourKey),
    ]);
    if (dayCount === 1) {
      await this.redis.expire(dayKey, 86_400);
    }
    if (hourCount === 1) {
      await this.redis.expire(hourKey, 3_600);
    }
    if (hourCount > HOURLY_REQUEST_LIMIT) {
      throw new BadRequestException(
        `Too many connection requests. Try again in a bit (max ${HOURLY_REQUEST_LIMIT}/hour).`,
      );
    }
    if (dayCount > DAILY_REQUEST_LIMIT) {
      throw new BadRequestException(
        `Daily connection request limit reached (${DAILY_REQUEST_LIMIT})`,
      );
    }
  }

  private async findExistingConnection(fromUserId: string, toUserId: string) {
    const connections = await this.prisma.connection.findMany({
      where: {
        OR: [
          { fromUserId, toUserId },
          { fromUserId: toUserId, toUserId: fromUserId },
        ],
      },
    });

    if (!connections.length) return null;

    return connections.sort(
      (a, b) =>
        CONNECTION_STATUS_PRIORITY[b.status] - CONNECTION_STATUS_PRIORITY[a.status],
    )[0];
  }

  private mapConnectionUser(profile: ProfileWithUser | null, userId: string) {
    if (!profile) {
      return {
        userId,
        fullName: null,
        headline: null,
        avatarUrl: null,
        bannerUrl: null,
        role: null,
      };
    }
    return {
      userId: profile.userId,
      fullName: publicDisplayName(profile),
      headline: publicHeadline(profile),
      avatarUrl: profile.avatarUrl,
      bannerUrl: profile.bannerUrl,
      role: profile.user.role,
      currentCompany: profile.currentCompany,
      location: profile.location,
    };
  }

  async sendRequest(fromUserId: string, dto: SendConnectionDto) {
    if (fromUserId === dto.toUserId) {
      throw new BadRequestException('You cannot connect with yourself');
    }

    const target = await this.prisma.profile.findUnique({
      where: { userId: dto.toUserId },
      include: { user: { select: { id: true, email: true, role: true, updatedAt: true } } },
    });
    if (!target) {
      throw new NotFoundException('User not found');
    }

    await this.assertNotBlocked(fromUserId, dto.toUserId);
    await this.enforceRateLimit(fromUserId);

    const existing = await this.findExistingConnection(fromUserId, dto.toUserId);
    if (existing) {
      if (existing.status === ConnectionStatus.ACCEPTED) {
        throw new BadRequestException('You are already connected');
      }
      if (existing.status === ConnectionStatus.PENDING) {
        throw new BadRequestException('A connection request already exists');
      }
    }

    const sender = await this.prisma.profile.findUnique({
      where: { userId: fromUserId },
      include: { user: { select: { id: true, email: true, role: true, updatedAt: true } } },
    });

    const connection =
      existing &&
      (existing.status === ConnectionStatus.REJECTED ||
        existing.status === ConnectionStatus.CANCELLED)
        ? await this.prisma.connection.update({
            where: { id: existing.id },
            data: {
              fromUserId,
              toUserId: dto.toUserId,
              status: ConnectionStatus.PENDING,
              message: dto.message?.trim() || null,
              respondedAt: null,
            },
          })
        : await this.prisma.connection.create({
            data: {
              fromUserId,
              toUserId: dto.toUserId,
              message: dto.message?.trim() || null,
              status: ConnectionStatus.PENDING,
            },
          });

    const senderName = sender ? publicDisplayName(sender) : 'Someone';
    const note = dto.message?.trim();
    if (note) {
      await this.messages.seedInvitationMessage(fromUserId, dto.toUserId, note);
    }

    await this.notifications.create({
      userId: dto.toUserId,
      type: NotificationType.CONNECTION_REQUEST,
      title: 'New connection request',
      body: note
        ? `${senderName}: ${note.length > 100 ? `${note.slice(0, 100)}…` : note}`
        : `${senderName} wants to connect with you.`,
      linkUrl: note ? `/messages?with=${fromUserId}` : '/network?tab=pending',
      metadata: { connectionId: connection.id, fromUserId },
      actorId: fromUserId,
    });

    return connection;
  }

  async acceptRequest(userId: string, connectionId: string) {
    const connection = await this.prisma.connection.findUnique({
      where: { id: connectionId },
    });
    if (!connection || connection.toUserId !== userId) {
      throw new NotFoundException('Connection request not found');
    }
    if (connection.status !== ConnectionStatus.PENDING) {
      throw new BadRequestException('This request is no longer pending');
    }

    const updated = await this.prisma.connection.update({
      where: { id: connectionId },
      data: {
        status: ConnectionStatus.ACCEPTED,
        respondedAt: new Date(),
      },
    });

    await this.notifications.dismissConnectionRequestNotifications(
      userId,
      connectionId,
    );

    const accepter = await this.prisma.profile.findUnique({
      where: { userId },
      include: { user: { select: { id: true, email: true, role: true, updatedAt: true } } },
    });
    const accepterName = accepter ? publicDisplayName(accepter) : 'Someone';

    await this.notifications.create({
      userId: connection.fromUserId,
      type: NotificationType.CONNECTION_ACCEPTED,
      title: 'Connection accepted',
      body: `${accepterName} accepted your connection request.`,
      linkUrl: `/network/${userId}`,
      metadata: { connectionId, userId, fromUserId: userId },
      actorId: userId,
    });

    if (connection.message?.trim()) {
      await this.messages.seedInvitationMessage(
        connection.fromUserId,
        connection.toUserId,
        connection.message,
      );
    }

    return updated;
  }

  async rejectRequest(userId: string, connectionId: string) {
    const connection = await this.prisma.connection.findUnique({
      where: { id: connectionId },
    });
    if (!connection || connection.toUserId !== userId) {
      throw new NotFoundException('Connection request not found');
    }
    if (connection.status !== ConnectionStatus.PENDING) {
      throw new BadRequestException('This request is no longer pending');
    }

    const updated = await this.prisma.connection.update({
      where: { id: connectionId },
      data: {
        status: ConnectionStatus.REJECTED,
        respondedAt: new Date(),
      },
    });

    await this.notifications.dismissConnectionRequestNotifications(
      userId,
      connectionId,
    );

    return updated;
  }

  async cancelRequest(userId: string, connectionId: string) {
    const connection = await this.prisma.connection.findUnique({
      where: { id: connectionId },
    });
    if (!connection || connection.fromUserId !== userId) {
      throw new NotFoundException('Connection request not found');
    }
    if (connection.status !== ConnectionStatus.PENDING) {
      throw new BadRequestException('Only pending requests can be cancelled');
    }

    const updated = await this.prisma.connection.update({
      where: { id: connectionId },
      data: { status: ConnectionStatus.CANCELLED },
    });

    await this.notifications.dismissConnectionRequestNotifications(
      connection.toUserId,
      connectionId,
    );

    return updated;
  }

  async removeConnection(userId: string, otherUserId: string) {
    const connection = await this.findExistingConnection(userId, otherUserId);
    if (!connection || connection.status !== ConnectionStatus.ACCEPTED) {
      throw new NotFoundException('Connection not found');
    }

    // Soft-cancel so both people stay discoverable/searchable and can reconnect.
    // Hard-deleting made former connections vanish from recruiter search pools
    // (and broke reconnect flows that reuse the existing row).
    return this.prisma.connection.update({
      where: { id: connection.id },
      data: {
        status: ConnectionStatus.CANCELLED,
        respondedAt: new Date(),
      },
    });
  }

  /** Any prior/current connection between two users (including cancelled/rejected). */
  async hasConnectionHistory(userId: string, otherUserId: string): Promise<boolean> {
    const row = await this.prisma.connection.findFirst({
      where: {
        OR: [
          { fromUserId: userId, toUserId: otherUserId },
          { fromUserId: otherUserId, toUserId: userId },
        ],
      },
      select: { id: true },
    });
    return Boolean(row);
  }

  /** Other user IDs this user has any connection row with (any status). */
  async listRelatedUserIds(userId: string): Promise<string[]> {
    const rows = await this.prisma.connection.findMany({
      where: {
        OR: [{ fromUserId: userId }, { toUserId: userId }],
      },
      select: { fromUserId: true, toUserId: true },
    });
    const ids = new Set<string>();
    for (const row of rows) {
      ids.add(row.fromUserId === userId ? row.toUserId : row.fromUserId);
    }
    return [...ids];
  }

  async getStatus(userId: string, otherUserId: string) {
    const connection = await this.findExistingConnection(userId, otherUserId);
    if (!connection) {
      return { status: 'NONE' as const, connectionId: null, direction: null };
    }

    if (connection.status === ConnectionStatus.REJECTED) {
      return { status: 'NONE' as const, connectionId: null, direction: null };
    }

    if (connection.status === ConnectionStatus.CANCELLED) {
      return { status: 'NONE' as const, connectionId: null, direction: null };
    }

    let direction: 'sent' | 'received' | null = null;
    if (connection.status === ConnectionStatus.PENDING) {
      direction = connection.fromUserId === userId ? 'sent' : 'received';
    }

    return {
      status: connection.status,
      connectionId: connection.id,
      direction,
    };
  }

  async listConnections(userId: string, page = 1, limit = 20) {
    const skip = (page - 1) * limit;
    const where = {
      status: ConnectionStatus.ACCEPTED,
      ...connectionWhereEither(userId),
    };

    const [items, total] = await Promise.all([
      this.prisma.connection.findMany({
        where,
        orderBy: { updatedAt: 'desc' },
        skip,
        take: limit,
      }),
      this.prisma.connection.count({ where }),
    ]);

    const otherIds = items.map((c) =>
      c.fromUserId === userId ? c.toUserId : c.fromUserId,
    );
    const profiles = await this.prisma.profile.findMany({
      where: { userId: { in: otherIds } },
      include: { user: { select: { id: true, email: true, role: true, updatedAt: true } } },
    });
    const profileMap = new Map(profiles.map((p) => [p.userId, p]));

    return {
      items: items.map((c) => {
        const otherUserId = c.fromUserId === userId ? c.toUserId : c.fromUserId;
        return {
          connectionId: c.id,
          connectedAt: c.respondedAt ?? c.updatedAt,
          user: {
            ...this.mapConnectionUser(profileMap.get(otherUserId) ?? null, otherUserId),
            connectionStatus: 'ACCEPTED' as const,
            connectionId: c.id,
          },
        };
      }),
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  async listPendingReceived(userId: string, page = 1, limit = 20) {
    const skip = (page - 1) * limit;
    const where = { toUserId: userId, status: ConnectionStatus.PENDING };

    const [items, total] = await Promise.all([
      this.prisma.connection.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      this.prisma.connection.count({ where }),
    ]);

    const senderIds = items.map((c) => c.fromUserId);
    const profiles = await this.prisma.profile.findMany({
      where: { userId: { in: senderIds } },
      include: { user: { select: { id: true, email: true, role: true, updatedAt: true } } },
    });
    const profileMap = new Map(profiles.map((p) => [p.userId, p]));

    return {
      items: items.map((c) => ({
        id: c.id,
        message: c.message,
        createdAt: c.createdAt,
        fromUser: this.mapConnectionUser(profileMap.get(c.fromUserId) ?? null, c.fromUserId),
      })),
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  async listPendingSent(userId: string, page = 1, limit = 20) {
    const skip = (page - 1) * limit;
    const where = { fromUserId: userId, status: ConnectionStatus.PENDING };

    const [items, total] = await Promise.all([
      this.prisma.connection.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      this.prisma.connection.count({ where }),
    ]);

    const targetIds = items.map((c) => c.toUserId);
    const profiles = await this.prisma.profile.findMany({
      where: { userId: { in: targetIds } },
      include: { user: { select: { id: true, email: true, role: true, updatedAt: true } } },
    });
    const profileMap = new Map(profiles.map((p) => [p.userId, p]));

    return {
      items: items.map((c) => ({
        id: c.id,
        message: c.message,
        createdAt: c.createdAt,
        toUser: this.mapConnectionUser(profileMap.get(c.toUserId) ?? null, c.toUserId),
      })),
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  async listRecentlyConnected(userId: string, limit = 10) {
    const result = await this.listConnections(userId, 1, limit);
    return result.items;
  }

  async countConnections(userId: string) {
    return this.prisma.connection.count({
      where: {
        status: ConnectionStatus.ACCEPTED,
        ...connectionWhereEither(userId),
      },
    });
  }

  async getMutualConnections(userId: string, otherUserId: string, limit = 10) {
    const myConnections = await this.prisma.connection.findMany({
      where: {
        status: ConnectionStatus.ACCEPTED,
        OR: [{ fromUserId: userId }, { toUserId: userId }],
      },
      select: { fromUserId: true, toUserId: true },
    });

    const mySet = new Set(
      myConnections.map((c) => (c.fromUserId === userId ? c.toUserId : c.fromUserId)),
    );

    const theirConnections = await this.prisma.connection.findMany({
      where: {
        status: ConnectionStatus.ACCEPTED,
        OR: [{ fromUserId: otherUserId }, { toUserId: otherUserId }],
      },
      select: { fromUserId: true, toUserId: true },
    });

    const mutualIds = theirConnections
      .map((c) => (c.fromUserId === otherUserId ? c.toUserId : c.fromUserId))
      .filter((id) => mySet.has(id) && id !== userId && id !== otherUserId)
      .slice(0, limit);

    const profiles = await this.prisma.profile.findMany({
      where: { userId: { in: mutualIds } },
      include: { user: { select: { id: true, email: true, role: true, updatedAt: true } } },
    });

    return {
      count: mutualIds.length,
      items: profiles.map((p) => this.mapConnectionUser(p, p.userId)),
    };
  }

  async blockUser(blockerId: string, blockedId: string, reason?: string) {
    if (blockerId === blockedId) {
      throw new BadRequestException('You cannot block yourself');
    }

    const connection = await this.findExistingConnection(blockerId, blockedId);
    if (connection) {
      await this.prisma.connection.delete({ where: { id: connection.id } });
    }

    return this.prisma.userBlock.upsert({
      where: { blockerId_blockedId: { blockerId, blockedId } },
      create: { blockerId, blockedId, reason: reason?.trim() || null },
      update: { reason: reason?.trim() || null },
    });
  }

  async unblockUser(blockerId: string, blockedId: string) {
    await this.prisma.userBlock.deleteMany({
      where: { blockerId, blockedId },
    });
    return { success: true };
  }

  async listBlockedUsers(blockerId: string) {
    const rows = await this.prisma.userBlock.findMany({
      where: { blockerId },
      orderBy: { createdAt: 'desc' },
      include: {
        blocked: {
          select: {
            id: true,
            email: true,
            profile: { select: { fullName: true, avatarUrl: true } },
          },
        },
      },
    });

    return {
      items: rows.map((row) => ({
        userId: row.blocked.id,
        fullName:
          row.blocked.profile?.fullName?.trim() ||
          row.blocked.email.split('@')[0] ||
          null,
        avatarUrl: row.blocked.profile?.avatarUrl ?? null,
        blockedAt: row.createdAt.toISOString(),
      })),
    };
  }

  async getNetworkStats(userId: string) {
    const [connections, pendingReceived, pendingSent] = await Promise.all([
      this.countConnections(userId),
      this.prisma.connection.count({
        where: { toUserId: userId, status: ConnectionStatus.PENDING },
      }),
      this.prisma.connection.count({
        where: { fromUserId: userId, status: ConnectionStatus.PENDING },
      }),
    ]);

    return { connections, pendingReceived, pendingSent };
  }
}
