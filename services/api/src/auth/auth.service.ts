import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  AuthActivityMethod,
  AuthActivityType,
  User,
  UserRole,
} from '@prisma/client';
import { isRecruiterCompanyEmail, RECRUITER_COMPANY_EMAIL_MESSAGE } from '../common/utils/recruiter-email';
import * as bcrypt from 'bcrypt';
import { randomInt, randomUUID } from 'crypto';
import { existsSync, readdirSync, unlinkSync } from 'fs';
import { OAuth2Client } from 'google-auth-library';
import { join } from 'path';
import { normalizeEmail } from '../common/utils/normalize-email';
import { EmailService } from '../email/email.service';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { UsersService } from '../users/users.service';
import { ChangePasswordDto } from './dto/change-password.dto';
import { CompleteOnboardingDto } from './dto/complete-onboarding.dto';
import { DeleteAccountDto } from './dto/delete-account.dto';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { GoogleAuthDto } from './dto/google-auth.dto';
import { AppleAuthDto } from './dto/apple-auth.dto';
import { verifyAppleIdentityToken } from './apple-auth';
import { LoginDto } from './dto/login.dto';
import { ResendOtpDto } from './dto/resend-otp.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { SendOtpDto } from './dto/send-otp.dto';
import { SetPasswordDto } from './dto/set-password.dto';
import { VerifyOtpDto } from './dto/verify-otp.dto';
import { AdminPortalLoginDto } from './dto/admin-portal-login.dto';
import {
  ADMIN_PORTAL_JWT_TYP,
  isAdminPortalConfigured,
} from './admin-portal-auth';
import { timingSafeEqual } from 'crypto';

const REFRESH_TTL_SECONDS = 7 * 24 * 60 * 60;
/** Keep a rotated refresh token reusable briefly so concurrent refreshes don't log users out. */
const REFRESH_GRACE_SECONDS = 60;
const OTP_TTL_SECONDS = 10 * 60;
const RESET_OTP_TTL_SECONDS = 15 * 60;
const OTP_REDIS_PREFIX = 'register-otp:';
const RESET_OTP_PREFIX = 'reset-otp:';
const OTP_SEND_RATE_PREFIX = 'otp-send-rate:';
const OTP_VERIFY_RATE_PREFIX = 'otp-verify-rate:';
const RESET_SEND_RATE_PREFIX = 'reset-send-rate:';
const LOGIN_RATE_PREFIX = 'login-rate:';
const MAX_OTP_SENDS_PER_HOUR = 5;
const MAX_OTP_VERIFY_ATTEMPTS = 5;
const MAX_LOGIN_ATTEMPTS = 10;
const RATE_WINDOW_SECONDS = 60 * 60;
const VERIFY_RATE_WINDOW_SECONDS = 15 * 60;
const LOGIN_RATE_WINDOW_SECONDS = 15 * 60;

@Injectable()
export class AuthService {
  private googleClient: OAuth2Client | null = null;

  constructor(
    private usersService: UsersService,
    private jwtService: JwtService,
    private redisService: RedisService,
    private emailService: EmailService,
    private prisma: PrismaService,
  ) {}

  async sendRegistrationOtp(dto: SendOtpDto) {
    const email = normalizeEmail(dto.email);
    if (dto.role === UserRole.RECRUITER) {
      this.assertRecruiterCompanyEmail(email);
    }
    const existing = await this.usersService.findByEmail(email);
    if (existing) {
      this.throwExistingAccountConflict(existing);
    }

    await this.checkRateLimit(
      `${OTP_SEND_RATE_PREFIX}${email}`,
      MAX_OTP_SENDS_PER_HOUR,
      RATE_WINDOW_SECONDS,
    );

    const otp = String(randomInt(100000, 1000000));
    const passwordHash = await bcrypt.hash(dto.password, 12);
    const otpKey = `${OTP_REDIS_PREFIX}${email}`;

    await this.redisService.set(
      otpKey,
      JSON.stringify({ otp, passwordHash, role: dto.role }),
      OTP_TTL_SECONDS,
    );
    await this.redisService.del(`${OTP_VERIFY_RATE_PREFIX}${email}`);

    try {
      await this.emailService.sendOtpEmail(email, otp);
    } catch (err) {
      await this.redisService.del(otpKey);
      throw err;
    }

    return { success: true, message: 'Verification code sent to your email.' };
  }

  async resendRegistrationOtp(dto: ResendOtpDto) {
    const email = normalizeEmail(dto.email);
    const otpKey = `${OTP_REDIS_PREFIX}${email}`;
    const stored = await this.redisService.get(otpKey);

    if (!stored) {
      throw new BadRequestException(
        'No pending registration found. Please start registration again.',
      );
    }

    const existing = await this.usersService.findByEmail(email);
    if (existing) {
      await this.redisService.del(otpKey);
      this.throwExistingAccountConflict(existing);
    }

    await this.checkRateLimit(
      `${OTP_SEND_RATE_PREFIX}${email}`,
      MAX_OTP_SENDS_PER_HOUR,
      RATE_WINDOW_SECONDS,
    );

    const payload = JSON.parse(stored) as {
      otp: string;
      passwordHash: string;
      role: UserRole;
    };
    const otp = String(randomInt(100000, 1000000));

    await this.redisService.set(
      otpKey,
      JSON.stringify({ ...payload, otp }),
      OTP_TTL_SECONDS,
    );
    await this.redisService.del(`${OTP_VERIFY_RATE_PREFIX}${email}`);

    try {
      await this.emailService.sendOtpEmail(email, otp);
    } catch (err) {
      throw err;
    }

    return { success: true, message: 'A new verification code has been sent.' };
  }

  async verifyRegistrationOtp(dto: VerifyOtpDto) {
    const email = normalizeEmail(dto.email);
    const key = `${OTP_REDIS_PREFIX}${email}`;
    const stored = await this.redisService.get(key);

    if (!stored) {
      throw new BadRequestException(
        'Verification code expired or not found. Please request a new one.',
      );
    }

    await this.checkRateLimit(
      `${OTP_VERIFY_RATE_PREFIX}${email}`,
      MAX_OTP_VERIFY_ATTEMPTS,
      VERIFY_RATE_WINDOW_SECONDS,
    );

    const payload = JSON.parse(stored) as {
      otp: string;
      passwordHash: string;
      role: UserRole;
    };

    if (payload.otp !== dto.otp) {
      throw new BadRequestException('Invalid verification code.');
    }

    if (payload.role === UserRole.RECRUITER) {
      this.assertRecruiterCompanyEmail(email);
    }

    const existing = await this.usersService.findByEmail(email);
    if (existing) {
      await this.redisService.del(key);
      this.throwExistingAccountConflict(existing);
    }

    const user = await this.usersService.create({
      email,
      passwordHash: payload.passwordHash,
      role: payload.role,
      emailVerified: true,
    });

    await this.redisService.del(key);
    await this.redisService.del(`${OTP_VERIFY_RATE_PREFIX}${email}`);
    await this.trackAuthActivity(
      user,
      AuthActivityType.SIGNUP,
      AuthActivityMethod.PASSWORD,
    );

    const withProfile = await this.usersService.findByIdWithProfile(user.id);
    const tokens = await this.issueTokens(user.id, user.email, user.role);
    return {
      user: this.usersService.toPublic(user, withProfile?.profile),
      ...tokens,
    };
  }

  async login(dto: LoginDto) {
    const email = normalizeEmail(dto.email);

    await this.checkRateLimit(
      `${LOGIN_RATE_PREFIX}${email}`,
      MAX_LOGIN_ATTEMPTS,
      LOGIN_RATE_WINDOW_SECONDS,
    );

    const user = await this.usersService.findByEmail(email);
    if (!user) {
      throw new UnauthorizedException('Invalid credentials');
    }

    this.assertEmailVerified(user);

    if (user.role === UserRole.RECRUITER) {
      this.assertRecruiterCompanyEmail(email);
    }

    if (!user.passwordHash && user.appleId && !user.googleId) {
      throw new HttpException(
        {
          statusCode: HttpStatus.UNAUTHORIZED,
          message:
            'This account was created using Sign in with Apple. Please continue with Apple or create a password.',
          code: 'APPLE_ACCOUNT',
        },
        HttpStatus.UNAUTHORIZED,
      );
    }

    if (!user.passwordHash) {
      throw new HttpException(
        {
          statusCode: HttpStatus.UNAUTHORIZED,
          message:
            'This account was created using Google Sign-In. Please continue with Google or create a password.',
          code: 'GOOGLE_ACCOUNT',
        },
        HttpStatus.UNAUTHORIZED,
      );
    }

    const valid = await bcrypt.compare(dto.password, user.passwordHash);
    if (!valid) {
      throw new UnauthorizedException('Invalid credentials');
    }

    await this.redisService.del(`${LOGIN_RATE_PREFIX}${email}`);
    await this.trackAuthActivity(
      user,
      AuthActivityType.LOGIN,
      AuthActivityMethod.PASSWORD,
    );

    const withProfile = await this.usersService.findByIdWithProfile(user.id);
    const tokens = await this.issueTokens(user.id, user.email, user.role);
    return {
      user: this.usersService.toPublic(user, withProfile?.profile),
      ...tokens,
    };
  }

  async loginWithGoogle(dto: GoogleAuthDto) {
    const googleUser = await this.verifyGoogleToken(dto.idToken);
    const role = dto.role ?? UserRole.CANDIDATE;
    const email = normalizeEmail(googleUser.email);

    let user = await this.usersService.findByGoogleId(googleUser.googleId);
    let activityType: AuthActivityType = AuthActivityType.LOGIN;

    if (!user) {
      const byEmail = await this.usersService.findByEmail(email);
      if (byEmail) {
        if (byEmail.role === UserRole.RECRUITER) {
          this.assertRecruiterCompanyEmail(email);
        }
        if (byEmail.googleId && byEmail.googleId !== googleUser.googleId) {
          throw new ConflictException(
            'Email already linked to another Google account',
          );
        }
        const linked = await this.usersService.linkGoogleAccount(
          byEmail.id,
          googleUser.googleId,
          { fullName: googleUser.fullName, avatarUrl: googleUser.avatarUrl },
        );
        user = linked!;
      } else {
        if (role === UserRole.RECRUITER) {
          this.assertRecruiterCompanyEmail(email);
        }
        user = await this.usersService.createGoogleUser({
          email,
          googleId: googleUser.googleId,
          role,
          fullName: googleUser.fullName,
          avatarUrl: googleUser.avatarUrl,
        });
        activityType = AuthActivityType.SIGNUP;
      }
    }

    if (user.role === UserRole.RECRUITER) {
      this.assertRecruiterCompanyEmail(email);
    }

    await this.trackAuthActivity(
      user,
      activityType,
      AuthActivityMethod.GOOGLE,
    );

    const withProfile = await this.usersService.findByIdWithProfile(user.id);
    const tokens = await this.issueTokens(user.id, user.email, user.role);
    return {
      user: this.usersService.toPublic(user, withProfile?.profile),
      ...tokens,
    };
  }

  async loginWithApple(dto: AppleAuthDto) {
    const apple = await verifyAppleIdentityToken(dto.identityToken);
    const role = dto.role ?? UserRole.CANDIDATE;
    const fullName = dto.fullName?.trim() || null;

    let user = await this.prisma.user.findUnique({ where: { appleId: apple.appleId } });
    let activityType: AuthActivityType = AuthActivityType.LOGIN;

    if (!user) {
      if (!apple.email) {
        throw new UnauthorizedException('Apple did not share a verified email address.');
      }
      const email = normalizeEmail(apple.email);
      const byEmail = await this.usersService.findByEmail(email);

      if (byEmail) {
        if (byEmail.appleId && byEmail.appleId !== apple.appleId) {
          throw new ConflictException('Email already linked to another Apple account');
        }
        if (byEmail.role === UserRole.RECRUITER) {
          this.assertRecruiterCompanyEmail(email);
        }
        user = await this.prisma.user.update({
          where: { id: byEmail.id },
          data: { appleId: apple.appleId, emailVerified: true },
        });
        if (fullName) {
          await this.prisma.profile.updateMany({
            where: { userId: user.id, fullName: null },
            data: { fullName },
          });
        }
      } else {
        if (role === UserRole.RECRUITER) {
          this.assertRecruiterCompanyEmail(email);
        }
        user = await this.prisma.user.create({
          data: {
            email,
            appleId: apple.appleId,
            role,
            emailVerified: true,
            profile: { create: { fullName } },
          },
        });
        activityType = AuthActivityType.SIGNUP;
      }
    }

    if (user.role === UserRole.RECRUITER) {
      this.assertRecruiterCompanyEmail(user.email);
    }

    await this.trackAuthActivity(user, activityType, AuthActivityMethod.APPLE);

    const withProfile = await this.usersService.findByIdWithProfile(user.id);
    const tokens = await this.issueTokens(user.id, user.email, user.role);
    return {
      user: this.usersService.toPublic(user, withProfile?.profile),
      ...tokens,
    };
  }

  async forgotPassword(dto: ForgotPasswordDto) {
    const email = normalizeEmail(dto.email);
    const user = await this.usersService.findByEmail(email);

    if (!user) {
      throw new NotFoundException({
        message: 'This email is not registered with us.',
        code: 'EMAIL_NOT_REGISTERED',
      });
    }

    if (!user.passwordHash && user.appleId && !user.googleId) {
      throw new HttpException(
        {
          statusCode: HttpStatus.BAD_REQUEST,
          message:
            'This account uses Sign in with Apple. Please sign in with Apple or create a password in Settings.',
          code: 'APPLE_ACCOUNT',
        },
        HttpStatus.BAD_REQUEST,
      );
    }

    if (!user.passwordHash) {
      throw new HttpException(
        {
          statusCode: HttpStatus.BAD_REQUEST,
          message:
            'This account uses Google Sign-In. Please sign in with Google or create a password in Settings.',
          code: 'GOOGLE_ACCOUNT',
        },
        HttpStatus.BAD_REQUEST,
      );
    }

    await this.checkRateLimit(
      `${RESET_SEND_RATE_PREFIX}${email}`,
      MAX_OTP_SENDS_PER_HOUR,
      RATE_WINDOW_SECONDS,
    );

    const otp = String(randomInt(100000, 1000000));
    await this.redisService.set(
      `${RESET_OTP_PREFIX}${email}`,
      otp,
      RESET_OTP_TTL_SECONDS,
    );

    try {
      await this.emailService.sendPasswordResetEmail(email, otp);
    } catch (err) {
      await this.redisService.del(`${RESET_OTP_PREFIX}${email}`);
      throw err;
    }

    return {
      success: true,
      message: 'A reset code has been sent to your email.',
    };
  }

  async resetPassword(dto: ResetPasswordDto) {
    const email = normalizeEmail(dto.email);

    if (dto.password !== dto.confirmPassword) {
      throw new BadRequestException('Passwords do not match');
    }

    const key = `${RESET_OTP_PREFIX}${email}`;
    const storedOtp = await this.redisService.get(key);
    if (!storedOtp) {
      throw new BadRequestException(
        'Reset code expired or not found. Please request a new one.',
      );
    }

    await this.checkRateLimit(
      `${OTP_VERIFY_RATE_PREFIX}reset:${email}`,
      MAX_OTP_VERIFY_ATTEMPTS,
      VERIFY_RATE_WINDOW_SECONDS,
    );

    if (storedOtp !== dto.otp) {
      throw new BadRequestException('Invalid reset code.');
    }

    const user = await this.usersService.findByEmail(email);
    if (!user) {
      throw new BadRequestException('Account not found.');
    }

    const passwordHash = await bcrypt.hash(dto.password, 12);
    await this.usersService.setPassword(user.id, passwordHash);
    await this.redisService.del(key);
    await this.revokeAllSessions(user.id);

    return {
      success: true,
      message: 'Password reset successfully. Please sign in again on all devices.',
      sessionsRevoked: true,
    };
  }

  async setPassword(userId: string, dto: SetPasswordDto) {
    if (dto.password !== dto.confirmPassword) {
      throw new BadRequestException('Passwords do not match');
    }

    const user = await this.usersService.findById(userId);
    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    if (user.passwordHash) {
      throw new ConflictException(
        'Password is already set. Use change password instead.',
      );
    }

    const passwordHash = await bcrypt.hash(dto.password, 12);
    await this.usersService.setPassword(userId, passwordHash);

    // Drop any existing refresh sessions, then mint a fresh one for this device.
    return this.reissueAfterSessionRevoke(
      userId,
      'Password created successfully. Other devices have been signed out.',
    );
  }

  async changePassword(userId: string, dto: ChangePasswordDto) {
    if (dto.newPassword !== dto.confirmPassword) {
      throw new BadRequestException('Passwords do not match');
    }

    const user = await this.usersService.findById(userId);
    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    if (!user.passwordHash) {
      throw new BadRequestException(
        'No password is set. Use create password instead.',
      );
    }

    const valid = await bcrypt.compare(dto.currentPassword, user.passwordHash);
    if (!valid) {
      throw new UnauthorizedException('Current password is incorrect');
    }

    const passwordHash = await bcrypt.hash(dto.newPassword, 12);
    await this.usersService.setPassword(userId, passwordHash);

    return this.reissueAfterSessionRevoke(
      userId,
      'Password changed successfully. Other devices have been signed out.',
    );
  }

  /** Sign out every device (used by settings “Sign out all devices”). */
  async logoutAll(userId: string) {
    await this.revokeAllSessions(userId);
    return {
      success: true,
      message: 'Signed out of all devices.',
      sessionsRevoked: true,
    };
  }

  /**
   * Permanently delete the signed-in account and associated personal data.
   * Conversations the user is in are removed (matches privacy policy).
   */
  async deleteAccount(userId: string, dto: DeleteAccountDto) {
    const user = await this.usersService.findById(userId);
    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    if (user.passwordHash) {
      if (!dto.password) {
        throw new BadRequestException('Password is required to delete this account');
      }
      const valid = await bcrypt.compare(dto.password, user.passwordHash);
      if (!valid) {
        throw new UnauthorizedException('Password is incorrect');
      }
    }

    const email = user.email;

    // Collect upload paths before cascading DB deletes remove the rows.
    const uploadPaths = await this.collectUserUploadPaths(userId);
    for (const relative of uploadPaths) {
      this.safeUnlinkUpload(relative);
    }
    this.deleteUserIdPrefixedUploads(userId);

    await this.revokeAllSessions(userId);
    await this.redisService.del(`auth-epoch:${userId}`);

    // Cascade removes profile, jobs, applications, posts, messages, connections, etc.
    await this.prisma.user.delete({ where: { id: userId } });

    try {
      await this.prisma.newsletterSubscriber.deleteMany({ where: { email } });
    } catch {
      // newsletter table may be empty / unused
    }

    // Best-effort cleanup of email-keyed redis rate / otp keys
    await Promise.allSettled([
      this.redisService.del(`${OTP_REDIS_PREFIX}${email}`),
      this.redisService.del(`${RESET_OTP_PREFIX}${email}`),
      this.redisService.del(`${LOGIN_RATE_PREFIX}${email}`),
      this.redisService.del(`${OTP_SEND_RATE_PREFIX}${email}`),
      this.redisService.del(`${OTP_VERIFY_RATE_PREFIX}${email}`),
      this.redisService.del(`${OTP_VERIFY_RATE_PREFIX}reset:${email}`),
      this.redisService.del(`${RESET_SEND_RATE_PREFIX}${email}`),
    ]);

    return {
      success: true,
      message: 'Your account has been permanently deleted.',
    };
  }

  private async collectUserUploadPaths(userId: string): Promise<string[]> {
    const paths = new Set<string>();

    const [postMedia, comments, messages] = await Promise.all([
      this.prisma.postMedia.findMany({
        where: { post: { authorId: userId } },
        select: { url: true },
      }),
      this.prisma.postComment.findMany({
        where: { authorId: userId, attachmentUrl: { not: null } },
        select: { attachmentUrl: true },
      }),
      this.prisma.message.findMany({
        where: { senderId: userId, attachmentUrl: { not: null } },
        select: { attachmentUrl: true },
      }),
    ]);

    for (const row of postMedia) {
      if (row.url) paths.add(row.url);
    }
    for (const row of comments) {
      if (row.attachmentUrl) paths.add(row.attachmentUrl);
    }
    for (const row of messages) {
      if (row.attachmentUrl) paths.add(row.attachmentUrl);
    }

    return [...paths];
  }

  private deleteUserIdPrefixedUploads(userId: string) {
    const dirs = ['avatars', 'banners', 'resumes', 'company-logos'];
    const root = join(process.cwd(), 'uploads');
    for (const dir of dirs) {
      const absolute = join(root, dir);
      if (!existsSync(absolute)) continue;
      for (const name of readdirSync(absolute)) {
        if (name.startsWith(userId)) {
          try {
            unlinkSync(join(absolute, name));
          } catch {
            // ignore missing/locked files
          }
        }
      }
    }
  }

  private safeUnlinkUpload(relativeOrUrl: string) {
    try {
      let pathname = relativeOrUrl;
      if (pathname.startsWith('http://') || pathname.startsWith('https://')) {
        pathname = new URL(pathname).pathname;
      }
      const marker = '/uploads/';
      const idx = pathname.indexOf(marker);
      if (idx === -1) return;
      const relative = pathname.slice(idx + 1); // uploads/...
      // Prevent path traversal
      if (relative.includes('..')) return;
      const absolute = join(process.cwd(), relative);
      if (!absolute.startsWith(join(process.cwd(), 'uploads'))) return;
      if (existsSync(absolute)) unlinkSync(absolute);
    } catch {
      // ignore
    }
  }

  private async revokeAllSessions(userId: string) {
    await Promise.all([
      this.redisService.delByPattern(`refresh:${userId}:*`),
      this.redisService.delByPattern(`refresh-rotated:${userId}:*`),
      this.redisService.incr(`auth-epoch:${userId}`),
    ]);
  }

  private async reissueAfterSessionRevoke(userId: string, message: string) {
    await this.revokeAllSessions(userId);

    const withProfile = await this.usersService.findByIdWithProfile(userId);
    if (!withProfile) {
      throw new UnauthorizedException('User not found');
    }

    const tokens = await this.issueTokens(
      withProfile.id,
      withProfile.email,
      withProfile.role,
    );

    return {
      success: true,
      message,
      sessionsRevoked: true,
      user: this.usersService.toPublic(withProfile, withProfile.profile),
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
    };
  }

  async completeOnboarding(
    userId: string,
    dto: CompleteOnboardingDto,
    resumeFile?: Express.Multer.File,
  ) {
    const user = await this.usersService.findByIdWithProfile(userId);
    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    if (user.onboardingCompleted) {
      throw new ConflictException('Onboarding already completed');
    }

    const profileData: Record<string, string | null> = {};

    if (user.role === UserRole.CANDIDATE) {
      if (!dto.fullName?.trim()) {
        throw new BadRequestException('Full name is required');
      }
      if (!dto.phone?.trim()) {
        throw new BadRequestException('Phone number is required');
      }
      const phoneDigits = dto.phone.replace(/\D/g, '');
      if (phoneDigits.length !== 10) {
        throw new BadRequestException('Phone number must be exactly 10 digits');
      }
      if (!dto.location?.trim()) {
        throw new BadRequestException('Location is required');
      }
      profileData.fullName = dto.fullName.trim();
      profileData.phone = phoneDigits;
      profileData.location = dto.location.trim();
      if (dto.headline?.trim()) {
        profileData.headline = dto.headline.trim();
      }
    } else {
      if (!dto.companyName?.trim()) {
        throw new BadRequestException('Company name is required');
      }
      if (!dto.designation?.trim()) {
        throw new BadRequestException('Designation is required');
      }
      if (!dto.companyWebsite?.trim()) {
        throw new BadRequestException('Company website is required');
      }
      if (!dto.companySize?.trim()) {
        throw new BadRequestException('Company size is required');
      }
      if (!dto.phone?.trim()) {
        throw new BadRequestException('Phone number is required');
      }
      const phoneDigits = dto.phone.replace(/\D/g, '');
      if (phoneDigits.length !== 10) {
        throw new BadRequestException('Phone number must be exactly 10 digits');
      }
      if (!dto.location?.trim()) {
        throw new BadRequestException('Location is required');
      }
      profileData.currentCompany = dto.companyName.trim();
      profileData.designation = dto.designation.trim();
      profileData.companyWebsite = dto.companyWebsite.trim();
      profileData.companySize = dto.companySize.trim();
      profileData.phone = phoneDigits;
      profileData.location = dto.location.trim();
      profileData.fullName = dto.fullName?.trim() || dto.designation.trim();
      if (dto.industry?.trim()) {
        profileData.industry = dto.industry.trim();
      }
    }

    if (resumeFile && user.role === UserRole.CANDIDATE) {
      profileData.resumeUrl = await this.saveResume(userId, resumeFile);
      profileData.resumeFileName = resumeFile.originalname
        .replace(/[/\\]/g, '')
        .trim()
        .slice(0, 255) || 'resume.pdf';
    }

    await this.usersService.updateOnboardingProfile(userId, profileData);
    await this.usersService.markOnboardingComplete(userId);

    const updated = await this.usersService.findByIdWithProfile(userId);
    return {
      user: this.usersService.toPublic(updated!, updated!.profile),
    };
  }

  async refresh(refreshToken: string) {
    try {
      const payload = await this.jwtService.verifyAsync<{
        sub: string;
        email: string;
        role: string;
        jti: string;
        ave?: number;
      }>(refreshToken, {
        secret: process.env.JWT_REFRESH_SECRET,
      });

      await this.assertAuthEpoch(payload.sub, payload.ave);

      const key = `refresh:${payload.sub}:${payload.jti}`;
      const rotatedKey = `refresh-rotated:${payload.sub}:${payload.jti}`;

      // Atomic claim — only one concurrent refresh wins the rotation.
      const claimed = await this.redisService.getdel(key);
      if (claimed && claimed === refreshToken) {
        const withProfile = await this.usersService.findByIdWithProfile(
          payload.sub,
        );
        if (!withProfile) {
          throw new UnauthorizedException('User not found');
        }

        const tokens = await this.issueTokens(
          withProfile.id,
          withProfile.email,
          withProfile.role,
        );

        const session = {
          user: this.usersService.toPublic(withProfile, withProfile.profile),
          ...tokens,
        };

        await this.redisService.set(
          rotatedKey,
          JSON.stringify(session),
          REFRESH_GRACE_SECONDS,
        );

        return session;
      }

      // Lost the race or token was already rotated — reuse the winner's session.
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const rotated = await this.redisService.get(rotatedKey);
        if (rotated) {
          return JSON.parse(rotated);
        }
        await new Promise((resolve) => setTimeout(resolve, 40));
      }

      // Redis miss after restart/flush: JWT is still valid — re-issue instead of logging out.
      const withProfile = await this.usersService.findByIdWithProfile(payload.sub);
      if (!withProfile) {
        throw new UnauthorizedException('User not found');
      }
      const tokens = await this.issueTokens(
        withProfile.id,
        withProfile.email,
        withProfile.role,
      );
      return {
        user: this.usersService.toPublic(withProfile, withProfile.profile),
        ...tokens,
      };
    } catch (err) {
      if (err instanceof UnauthorizedException) throw err;
      throw new UnauthorizedException('Invalid refresh token');
    }
  }

  async logout(refreshToken?: string) {
    if (!refreshToken) return { success: true };

    try {
      const payload = await this.jwtService.verifyAsync(refreshToken, {
        secret: process.env.JWT_REFRESH_SECRET,
      });
      await this.redisService.del(`refresh:${payload.sub}:${payload.jti}`);
    } catch {
      // ignore invalid token on logout
    }

    return { success: true };
  }

  private assertRecruiterCompanyEmail(email: string): void {
    if (!isRecruiterCompanyEmail(email)) {
      throw new BadRequestException(RECRUITER_COMPANY_EMAIL_MESSAGE);
    }
  }

  private throwExistingAccountConflict(existing: User): never {
    if (existing.googleId && !existing.passwordHash) {
      throw new ConflictException({
        message:
          'An account with this email already exists. Please sign in with Google.',
        code: 'GOOGLE_ACCOUNT_EXISTS',
      });
    }

    throw new ConflictException({
      message: 'Account already exists. Please log in instead.',
      code: 'ACCOUNT_EXISTS',
    });
  }

  private assertEmailVerified(user: User) {
    if (!user.emailVerified) {
      throw new HttpException(
        {
          statusCode: HttpStatus.UNAUTHORIZED,
          message: 'Please verify your email before signing in.',
          code: 'EMAIL_NOT_VERIFIED',
        },
        HttpStatus.UNAUTHORIZED,
      );
    }
  }

  private async checkRateLimit(
    key: string,
    max: number,
    windowSeconds: number,
  ) {
    const count = await this.redisService.incr(key);
    if (count === 1) {
      await this.redisService.expire(key, windowSeconds);
    }
    if (count > max) {
      throw new HttpException(
        'Too many attempts. Please try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  private async saveResume(userId: string, file: Express.Multer.File) {
    const { existsSync, mkdirSync, writeFileSync } = await import('fs');
    const { extname, join } = await import('path');

    const allowed = new Set([
      'application/pdf',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ]);
    if (!allowed.has(file.mimetype)) {
      throw new BadRequestException('Resume must be PDF or Word document');
    }
    if (file.size > 5 * 1024 * 1024) {
      throw new BadRequestException('Resume must be 5 MB or smaller');
    }

    const dir = join(process.cwd(), 'uploads', 'resumes');
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }

    const ext = extname(file.originalname).toLowerCase() || '.pdf';
    const filename = `${userId}${ext}`;
    writeFileSync(join(dir, filename), file.buffer);

    return `/uploads/resumes/${filename}`;
  }

  private getGoogleAudiences(): string[] {
    const audiences = [
      process.env.GOOGLE_CLIENT_ID,
      process.env.GOOGLE_ANDROID_CLIENT_ID,
      process.env.GOOGLE_IOS_CLIENT_ID,
    ].filter((id): id is string => Boolean(id));

    if (audiences.length === 0) {
      throw new UnauthorizedException('Google sign-in is not configured');
    }

    return [...new Set(audiences)];
  }

  private getGoogleClient() {
    const clientId = process.env.GOOGLE_CLIENT_ID;
    if (!clientId) {
      throw new UnauthorizedException('Google sign-in is not configured');
    }
    if (!this.googleClient) {
      this.googleClient = new OAuth2Client(clientId);
    }
    return this.googleClient;
  }

  private async verifyGoogleToken(idToken: string) {
    const client = this.getGoogleClient();
    const audiences = this.getGoogleAudiences();
    const ticket = await client.verifyIdToken({
      idToken,
      audience: audiences.length === 1 ? audiences[0] : audiences,
    });
    const payload = ticket.getPayload();
    if (!payload?.email || !payload.sub) {
      throw new UnauthorizedException('Invalid Google token');
    }

    return {
      googleId: payload.sub,
      email: normalizeEmail(payload.email),
      fullName: payload.name ?? null,
      avatarUrl: payload.picture ?? null,
    };
  }

  private async issueTokens(userId: string, email: string, role: string) {
    const jti = randomUUID();
    const authEpoch = await this.getAuthEpoch(userId);
    const payload = { sub: userId, email, role, ave: authEpoch };

    const accessExpires = process.env.JWT_ACCESS_EXPIRES_IN ?? '60m';
    const refreshExpires = process.env.JWT_REFRESH_EXPIRES_IN ?? '7d';

    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync(payload, {
        secret: process.env.JWT_ACCESS_SECRET,
        expiresIn: accessExpires as `${number}${'s' | 'm' | 'h' | 'd'}`,
      }),
      this.jwtService.signAsync(
        { ...payload, jti },
        {
          secret: process.env.JWT_REFRESH_SECRET,
          expiresIn: refreshExpires as `${number}${'s' | 'm' | 'h' | 'd'}`,
        },
      ),
    ]);

    await this.redisService.set(
      `refresh:${userId}:${jti}`,
      refreshToken,
      REFRESH_TTL_SECONDS,
    );

    return { accessToken, refreshToken };
  }

  private async getAuthEpoch(userId: string) {
    const raw = await this.redisService.get(`auth-epoch:${userId}`);
    const parsed = raw ? Number(raw) : 0;
    return Number.isFinite(parsed) ? parsed : 0;
  }

  /** Used by JwtStrategy / media auth to reject tokens from revoked sessions. */
  async assertAuthEpoch(userId: string, tokenEpoch: number | undefined) {
    const current = await this.getAuthEpoch(userId);
    const claimed = typeof tokenEpoch === 'number' && Number.isFinite(tokenEpoch) ? tokenEpoch : 0;
    if (claimed !== current) {
      throw new UnauthorizedException('Session has been revoked. Please sign in again.');
    }
  }

  async adminPortalLogin(dto: AdminPortalLoginDto) {
    if (!isAdminPortalConfigured()) {
      throw new UnauthorizedException(
        'Admin portal login is not configured. Set ADMIN_PORTAL_USERNAME and ADMIN_PORTAL_PASSWORD on the API.',
      );
    }

    const expectedUser = process.env.ADMIN_PORTAL_USERNAME!.trim();
    const plainPassword = process.env.ADMIN_PORTAL_PASSWORD?.trim();
    const passwordHash = process.env.ADMIN_PORTAL_PASSWORD_HASH?.trim();

    if (dto.username.trim() !== expectedUser) {
      throw new UnauthorizedException('Invalid username or password');
    }

    let valid = false;
    if (passwordHash) {
      valid = await bcrypt.compare(dto.password, passwordHash);
    } else if (plainPassword) {
      valid = this.timingSafeEqualString(dto.password, plainPassword);
    }

    if (!valid) {
      throw new UnauthorizedException('Invalid username or password');
    }

    const token = await this.jwtService.signAsync(
      { typ: ADMIN_PORTAL_JWT_TYP, sub: expectedUser },
      {
        secret:
          process.env.JWT_ACCESS_SECRET ??
          'moons-dev-access-secret-change-in-production',
        expiresIn: '12h',
      },
    );

    return { ok: true as const, username: expectedUser, token };
  }

  private timingSafeEqualString(a: string, b: string): boolean {
    const bufA = Buffer.from(a);
    const bufB = Buffer.from(b);
    if (bufA.length !== bufB.length) return false;
    return timingSafeEqual(bufA, bufB);
  }

  /** Non-blocking signup/login event for admin analytics dashboard. */
  private async trackAuthActivity(
    user: Pick<User, 'id' | 'email' | 'role'>,
    type: AuthActivityType,
    method: AuthActivityMethod,
  ) {
    try {
      await this.prisma.authActivity.create({
        data: {
          userId: user.id,
          email: user.email,
          role: user.role,
          type,
          method,
        },
      });
    } catch {
      // Never fail auth because analytics write failed.
    }
  }
}
