import {
  Body,
  Controller,
  Get,
  Post,
  Request,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Response } from 'express';
import { AuthService } from './auth.service';
import { LoginDto } from './dto/login.dto';
import { SignupDto } from './dto/signup.dto';
import { JwtAuthGuard } from './jwt-auth.guard';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import {
  GoogleOAuthGuard,
  KakaoOAuthGuard,
  NaverOAuthGuard,
} from './oauth/oauth.guards';
import { NormalizedOAuthProfile } from './types/oauth-profile.type';
import { OAuthHandoffDto } from './dto/oauth-handoff.dto';
import { OAuthHandoffService } from './oauth/oauth-handoff.service';
import { CurrentUser } from './decorators/current-user.decorator';
import { AuthenticatedUser } from './types/authenticated-user.type';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly configService: ConfigService,
    private readonly oauthHandoffService: OAuthHandoffService,
  ) {}

  @Post('signup')
  signup(@Body() signupDto: SignupDto) {
    return this.authService.signup(signupDto);
  }

  @Post('login')
  login(@Body() loginDto: LoginDto) {
    return this.authService.login(loginDto);
  }

  @Post('refresh')
  refresh(@Body() refreshTokenDto: RefreshTokenDto) {
    return this.authService.refresh(refreshTokenDto.refreshToken);
  }

  @UseGuards(JwtAuthGuard)
  @Post('logout')
  async logout(@CurrentUser() user: AuthenticatedUser) {
    await this.authService.logout(user.sessionId);
    return { loggedOut: true };
  }

  @UseGuards(JwtAuthGuard)
  @Post('logout-all')
  async logoutAll(@CurrentUser() user: AuthenticatedUser) {
    await this.authService.logoutAll(user.id);
    return { loggedOut: true };
  }

  @UseGuards(JwtAuthGuard)
  @Get('me')
  me(@CurrentUser() user: AuthenticatedUser) {
    return {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      isPlatformAdmin: user.isPlatformAdmin,
    };
  }

  @UseGuards(GoogleOAuthGuard)
  @Get('oauth/google')
  googleLogin() {
    return;
  }

  @UseGuards(GoogleOAuthGuard)
  @Get('oauth/google/callback')
  googleCallback(
    @Request() request: { user: NormalizedOAuthProfile },
    @Res() response: Response,
  ) {
    return this.completeOAuth(request.user, response);
  }

  @UseGuards(NaverOAuthGuard)
  @Get('oauth/naver')
  naverLogin() {
    return;
  }

  @UseGuards(NaverOAuthGuard)
  @Get('oauth/naver/callback')
  naverCallback(
    @Request() request: { user: NormalizedOAuthProfile },
    @Res() response: Response,
  ) {
    return this.completeOAuth(request.user, response);
  }

  @UseGuards(KakaoOAuthGuard)
  @Get('oauth/kakao')
  kakaoLogin() {
    return;
  }

  @UseGuards(KakaoOAuthGuard)
  @Get('oauth/kakao/callback')
  kakaoCallback(
    @Request() request: { user: NormalizedOAuthProfile },
    @Res() response: Response,
  ) {
    return this.completeOAuth(request.user, response);
  }

  @Post('oauth/exchange')
  exchangeOAuthCode(@Body() handoffDto: OAuthHandoffDto) {
    return this.oauthHandoffService.consume(handoffDto.code);
  }

  private async completeOAuth(
    profile: NormalizedOAuthProfile,
    response: Response,
  ) {
    const tokens = await this.authService.oauthLogin(profile);
    const code = await this.oauthHandoffService.create(tokens);

    const frontendUrl = this.configService.get<string>(
      'FRONTEND_URL',
      'http://localhost:3000',
    );
    const callbackUrl = new URL('/api/auth/oauth/callback', frontendUrl);
    callbackUrl.searchParams.set('code', code);

    return response.redirect(302, callbackUrl.toString());
  }
}
