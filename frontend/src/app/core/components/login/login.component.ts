import { Component, OnInit, PLATFORM_ID, inject, signal } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { Router, RouterLink } from '@angular/router';
import { AuthService, RepoAccess } from '../../services/auth.service';

@Component({
  selector: 'app-login',
  standalone: true,
  imports: [RouterLink],
  templateUrl: './login.component.html',
  styleUrl: './login.component.css',
})
export class LoginComponent implements OnInit {
  readonly auth = inject(AuthService);
  private router = inject(Router);
  private platformId = inject(PLATFORM_ID);

  readonly signingIn = signal(false);
  readonly access = signal<RepoAccess>('public');
  readonly error = signal<'cancelled' | 'failed' | null>(null);

  ngOnInit() {
    if (!isPlatformBrowser(this.platformId)) return;

    this.access.set(this.auth.lastAccess());

    const accessToken = new URLSearchParams(window.location.hash.slice(1)).get('access_token');
    const error = new URLSearchParams(window.location.search).get('error');

    if (accessToken) {
      this.auth.setAccessToken(accessToken);
      this.leave(false);
    } else if (error && this.auth.isAuthenticated()) {
      // They were already signed in and only changing private access
      this.leave(true);
    } else if (error) {
      this.auth.finishGithubVisit(true);
      this.error.set(error === 'cancelled' ? 'cancelled' : 'failed');
    }
  }

  private leave(cancelled: boolean) {
    this.signingIn.set(true);
    this.router.navigate([this.auth.finishGithubVisit(cancelled)], { replaceUrl: true });
  }
}