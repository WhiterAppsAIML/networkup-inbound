import { Injectable, Inject } from '@nestjs/common';
import { App } from 'firebase-admin/app';
import { getAuth, Auth, DecodedIdToken, UserRecord } from 'firebase-admin/auth';


@Injectable()
export class FirebaseService {
  constructor(
    @Inject('FIREBASE_APP')
    private readonly firebaseApp: App
  ) { }

  get auth(): Auth {
    return getAuth(this.firebaseApp);
  }

  async verifyIdToken(idToken: string): Promise<DecodedIdToken> {
    return this.auth.verifyIdToken(idToken);
  }

  async getUser(uid: string): Promise<UserRecord> {
    return this.auth.getUser(uid);
  }

  async createCustomToken(uid: string, claims?: object): Promise<string> {
    return this.auth.createCustomToken(uid, claims);
  }
}