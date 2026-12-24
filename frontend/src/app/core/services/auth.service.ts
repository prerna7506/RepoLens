import { Injectable, signal, Inject, PLATFORM_ID } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Observable, tap, firstValueFrom } from 'rxjs';
import { Router } from '@angular/router';
interface RefreshResponse {
  accessToken: string;
}

export interface UserProfile {
  id: string;
  name: string;
  username: string;
  email: string;
  avatar_url?: string;
  github_id?: string;
  github_login?: string;
  private_access?: boolean;
}

export type RepoAccess = 'public' | 'private';

export interface GithubVisit {
  path: '/dashboard' | '/settings';
  repoUrl?: string;
  cancelled?: boolean;
}

const VISIT_KEY = 'githubVisit';
const ACCESS_KEY = 'repoAccess';

@Injectable({ providedIn: 'root' })
export class AuthService {
  private accessToken: string | null = null;
  isAuthenticated = signal<boolean>(false);
  currentUser = signal<UserProfile | null>(null);
  isInitialized = signal<boolean>(false);
  readonly githubVisit = signal<GithubVisit | null>(null);

  constructor(
    private http: HttpClient,
    private router: Router,
    @Inject(PLATFORM_ID) private platformId: Object,
  ) {}

  async init(): Promise<void> {
    if (!isPlatformBrowser(this.platformId)) {
      this.isInitialized.set(true);
      return;
    }

    try {
      const res = await firstValueFrom(
        this.http.post<RefreshResponse>('/auth/refresh', {}, { withCredentials: true }),
      );
      this.setAccessToken(res.accessToken);
    } catch {
      this.setAccessToken(null);
    } finally {
      this.isInitialized.set(true);
    }
  }

  setAccessToken(token: string | null) {
    this.accessToken = token;
    this.isAuthenticated.set(!!token);
  }

  getAccessToken(): string | null {
    return this.accessToken;
  }

  loginWithGithub(access: RepoAccess = 'public', visit: GithubVisit = { path: '/dashboard' }) {
    if (!isPlatformBrowser(this.platformId)) return;
    // The page is reloaded on the way back, so remember where to continue
    sessionStorage.setItem(VISIT_KEY, JSON.stringify(visit));
    window.location.href = `/auth/github?access=${access}`;
  }

  /** Called on the way back from GitHub. Returns the page to continue on. */
  finishGithubVisit(cancelled: boolean): GithubVisit['path'] {
    const saved = sessionStorage.getItem(VISIT_KEY);
    sessionStorage.removeItem(VISIT_KEY);
    const visit: GithubVisit = saved ? JSON.parse(saved) : { path: '/dashboard' };
    this.githubVisit.set({ ...visit, cancelled });
    return visit.path;
  }

  /** What this browser's user had last time, so they don't lose it by signing in again. */
  lastAccess(): RepoAccess {
    return localStorage.getItem(ACCESS_KEY) === 'private' ? 'private' : 'public';
  }

  refresh(): Observable<RefreshResponse> {
    return this.http
      .post<RefreshResponse>('/auth/refresh', {}, { withCredentials: true })
      .pipe(tap((res) => this.setAccessToken(res.accessToken)));
  }

  fetchProfile(): Observable<UserProfile> {
    return this.http.get<UserProfile>('/api/me', { withCredentials: true }).pipe(
      tap((user) => {
        this.currentUser.set(user);
        localStorage.setItem(ACCESS_KEY, user.private_access ? 'private' : 'public');
      }),
    );
  }

  updateProfile(payload: { name: string; username: string; email: string }) {
    return this.http
      .put<{ user: any }>('/api/users/profile', payload)
      .pipe(tap((res) => this.currentUser.set(res.user)));
  }

  logout(): void {
    this.http.post('/auth/logout', {}, { withCredentials: true }).subscribe({
      next: () => this.finishLogout(),
      error: () => this.finishLogout(),
    });
  }

  private finishLogout(): void {
    this.currentUser.set(null);
    this.setAccessToken(null);
    this.router.navigate(['/login']);
  }

  takeGithubVisit(): GithubVisit | null {
    const visit = this.githubVisit();
    this.githubVisit.set(null);
    return visit;
  }

  turnOffPrivateAccess(deleteRepos: boolean): Observable<{ deleted: number }> {
    return this.http
      .delete<{ deleted: number }>('/api/users/private-access', { params: { deleteRepos } })
      .pipe(
        tap(() => {
          localStorage.setItem(ACCESS_KEY, 'public');
          this.currentUser.update((user) => user && { ...user, private_access: false });
        }),
      );
  }
}
