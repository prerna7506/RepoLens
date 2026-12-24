import {
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { RouterLink } from '@angular/router';
import { CLAIMS, Claim, EXAMPLES, TOUR, toLines } from './landing.demo';

@Component({
  selector: 'app-landing',
  standalone: true,
  imports: [NgTemplateOutlet, RouterLink],
  templateUrl: './landing.component.html',
  styleUrls: ['./landing.component.css'],
})
export class LandingComponent {
  private demo = viewChild.required<ElementRef<HTMLElement>>('demo');
  private reducedMotion = false;
  private onScreen = signal(true);

  // Walkthrough
  readonly steps = ['Ask', 'Find the code', 'Read the answer', 'Verify it'];
  readonly examples = EXAMPLES;
  readonly active = signal(0);
  readonly step = signal(0);
  readonly playing = signal(true);
  readonly paused = computed(() => !this.playing() || !this.onScreen());
  // Goes up each time a step is started by hand, so its CSS animation starts again
  readonly run = signal(0);
  readonly citationIndex = signal(0);

  readonly example = computed(() => EXAMPLES[this.active()]);
  readonly lines = computed(() => toLines(this.example()));
  readonly questionWords = computed(() => this.example().question.split(' '));
  readonly answerWords = computed(() => this.example().answer.split(' '));
  // Lines light up once the answer is being written
  readonly cited = computed(() =>
    this.step() >= 2 ? this.example().citations[this.citationIndex()] : null,
  );

  // Check it yourself
  readonly claims = CLAIMS;
  readonly claimLines = toLines(EXAMPLES[0]);
  readonly guesses = signal<(boolean | null)[]>(CLAIMS.map(() => null));
  readonly shownClaim = signal<Claim | null>(null);
  readonly finished = computed(() => this.guesses().every((g) => g !== null));
  readonly score = computed(
    () => this.guesses().filter((g, i) => g === CLAIMS[i].supported).length,
  );

  readonly tour = TOUR;

  constructor() {
    let observer: IntersectionObserver | undefined;

    afterNextRender(() => {
      this.reducedMotion = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      if (this.reducedMotion) this.goToStep(3); // show the finished answer straight away

      // Don't animate while the walkthrough is scrolled out of view
      if (typeof IntersectionObserver === 'undefined') return;
      observer = new IntersectionObserver((entries) =>
        this.onScreen.set(entries[entries.length - 1].isIntersecting),
      );
      observer.observe(this.demo().nativeElement);
    });

    inject(DestroyRef).onDestroy(() => observer?.disconnect());
  }

  chooseQuestion(index: number): void {
    this.active.set(index);
    this.goToStep(this.reducedMotion ? 3 : 0);
  }

  goToStep(index: number): void {
    this.citationIndex.set(0);
    this.step.set(index);
    this.run.update((run) => run + 1);
    this.playing.set(!this.reducedMotion);
  }

  /** Called when the progress bar of the current step is full. */
  nextStep(): void {
    if (this.step() < this.steps.length - 1) this.step.update((step) => step + 1);
    else this.chooseQuestion((this.active() + 1) % EXAMPLES.length);
  }

  togglePlay(): void {
    this.playing.update((playing) => !playing);
  }

  showCitation(index: number): void {
    this.playing.set(false);
    this.citationIndex.set(index);
  }

  guess(index: number, supported: boolean): void {
    this.guesses.update((all) => all.map((g, i) => (i === index ? supported : g)));
    this.shownClaim.set(CLAIMS[index]);
  }

  resetGuesses(): void {
    this.guesses.set(CLAIMS.map(() => null));
    this.shownClaim.set(null);
  }

  inRange(line: number, range: { from: number; to: number } | null): boolean {
    return !!range && line >= range.from && line <= range.to;
  }

  scrollTo(section: HTMLElement): void {
    section.scrollIntoView({ behavior: this.reducedMotion ? 'auto' : 'smooth' });
  }
}