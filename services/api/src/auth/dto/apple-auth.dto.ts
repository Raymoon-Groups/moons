import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { IsEnum, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export class AppleAuthDto {
  @ApiProperty({ description: 'Identity token from Sign in with Apple' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(4096)
  identityToken!: string;

  @ApiPropertyOptional({ enum: UserRole, default: UserRole.CANDIDATE })
  @IsOptional()
  @IsEnum(UserRole)
  role?: UserRole;

  @ApiPropertyOptional({ description: 'Name shared by Apple on first sign-in' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  fullName?: string;
}
