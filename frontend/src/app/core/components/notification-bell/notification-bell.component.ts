import { Component, ElementRef, HostListener, OnDestroy, OnInit, PLATFORM_ID, inject, signal } from '@angular/core';
import { DatePipe, isPlatformBrowser } from '@angular/common';
import { Observable } from 'rxjs';
import { NotificationService, RepoNotification, UpdateDetails } from '../../services/notification.service';

@Component({
  selector: 'app-notification-bell',
  standalone: true,
  imports: [DatePipe],
  templateUrl: './notification-bell.component.html',
  styleUrl: './notification-bell.component.css'
})
export class NotificationBellComponent implements OnInit, OnDestroy {
  readonly notifications = inject(NotificationService);
  private host = inject(ElementRef);
  private isBrowser = isPlatformBrowser(inject(PLATFORM_ID));
  private timer?: ReturnType<typeof setInterval>;

  isOpen = signal(false);
  selected = signal<RepoNotification | null>(null);
  details = signal<UpdateDetails | null>(null);
  busy = signal(false);
  error = signal('');

  ngOnInit() {
    if (!this.isBrowser) return;
    this.notifications.refresh();
    this.timer = setInterval(() => this.notifications.refresh(), 60_000);
  }

  ngOnDestroy() {
    clearInterval(this.timer);
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent) {
    // composedPath still works when the clicked button was just removed from the page
    if (!event.composedPath().includes(this.host.nativeElement)) this.isOpen.set(false);
  }

  @HostListener('document:keydown.escape')
  close() {
    this.isOpen.set(false);
  }

  toggle() {
    this.isOpen.update((open) => !open);
    this.back();
  }

  back() {
    this.selected.set(null);
    this.details.set(null);
    this.error.set('');
  }

  select(item: RepoNotification) {
    this.back();
    this.selected.set(item);
    this.notifications.open(item.repo_id).subscribe({
      next: (details) => {
        if (this.selected()?.repo_id === item.repo_id) this.details.set(details);
      },
      error: (err) => {
        if (this.selected()?.repo_id === item.repo_id) this.showError(err);
      }
    });
  }

  update(repoId: string) {
    this.run(this.notifications.updateRepo(repoId));
  }

  dismiss(repoId: string) {
    this.run(this.notifications.dismiss(repoId));
  }

  repoName(url: string): string {
    return new URL(url).pathname.slice(1).replace(/\.git$/, '');
  }

  summary(item: RepoNotification): string {
    if (!item.commit_count) return 'New version on GitHub';
    return `${item.commit_count} new commit${item.commit_count === 1 ? '' : 's'}`;
  }

  private run(action: Observable<unknown>) {
    this.busy.set(true);
    action.subscribe({
      next: () => { this.busy.set(false); this.back(); },
      error: (err) => { this.busy.set(false); this.showError(err); }
    });
  }

  private showError(err: any) {
    this.error.set(err.error?.error || 'Something went wrong. Please try again.');
  }
}