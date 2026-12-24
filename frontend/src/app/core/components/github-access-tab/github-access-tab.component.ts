import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { AuthService } from '../../services/auth.service';

@Component({
  selector: 'app-github-access-tab',
  standalone: true,
  templateUrl: './github-access-tab.component.html',
  styleUrl: './github-access-tab.component.css',
})
export class GithubAccessTabComponent implements OnInit {
  private auth = inject(AuthService);

  readonly user = this.auth.currentUser;
  readonly isOn = computed(() => !!this.user()?.private_access);
  readonly asking = signal(false);
  readonly deleteRepos = signal(true);
  readonly working = signal(false);
  readonly message = signal('');

  ngOnInit() {
    if (this.auth.takeGithubVisit()?.cancelled) {
      this.message.set('You did not finish on GitHub. The switch below shows your current access.');
    }
  }

  toggle() {
    this.message.set('');
    if (this.isOn()) this.asking.update((asking) => !asking);
    else this.auth.loginWithGithub('private', { path: '/settings' });
  }

  turnOff() {
    this.working.set(true);
    this.message.set('');
    this.auth.turnOffPrivateAccess(this.deleteRepos()).subscribe({
      // RepoLens gave up all its access, so sign in again with public access
      next: () => this.auth.loginWithGithub('public', { path: '/settings' }),
      error: (err) => {
        this.working.set(false);
        this.message.set(err.error?.error || 'Private access could not be turned off. Please try again.');
      },
    });
  }
}