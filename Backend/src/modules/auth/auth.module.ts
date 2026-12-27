import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';

// Identity & Auth Module: Email OTP and WebAuthn login, plus the device signing key.
// Other modules read the logged-in student through AuthService.readSession.
@Module({
    controllers: [AuthController],
    providers: [AuthService],
    exports: [AuthService]
})
export class AuthModule {}
