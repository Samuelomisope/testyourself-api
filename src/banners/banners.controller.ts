import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AdminGuard } from '../auth/admin.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { AuthUser } from '../common/decorators/current-user.decorator';
import { BannersService } from './banners.service';
import type { BannerInput } from './banner-input';

@Controller('banners')
export class BannersController {
  constructor(private readonly banners: BannersService) {}

  // Any signed-in student: the one banner meant for them right now (or null).
  @UseGuards(JwtAuthGuard)
  @Get('active')
  async active(@CurrentUser() user: AuthUser) {
    return (await this.banners.activeFor(user.sub)) ?? null;
  }

  @UseGuards(JwtAuthGuard, AdminGuard)
  @Get()
  list() {
    return this.banners.list();
  }

  @UseGuards(JwtAuthGuard, AdminGuard)
  @Post()
  create(@Body() body: BannerInput, @CurrentUser() user: AuthUser) {
    return this.banners.create(body, user.sub);
  }

  @UseGuards(JwtAuthGuard, AdminGuard)
  @Patch(':id')
  update(@Param('id') id: string, @Body() body: BannerInput) {
    return this.banners.update(id, body);
  }

  @UseGuards(JwtAuthGuard, AdminGuard)
  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.banners.remove(id);
  }
}
