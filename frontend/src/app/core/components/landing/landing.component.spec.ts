import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { LandingComponent } from './landing.component';
import { EXAMPLES, highlight, toLines } from './landing.demo';

describe('LandingComponent', () => {
  let component: LandingComponent;
  let fixture: ComponentFixture<LandingComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [LandingComponent],
      providers: [provideRouter([])],
    }).compileComponents();

    fixture = TestBed.createComponent(LandingComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('lights up the cited lines from the answer step on', () => {
    component.goToStep(1);
    expect(component.cited()).toBeNull();
    component.goToStep(2);
    expect(component.cited()).toBe(EXAMPLES[0].citations[0]);
  });

  it('pauses when a citation is clicked', () => {
    component.goToStep(2);
    component.showCitation(1);
    expect(component.playing()).toBe(false);
    expect(component.cited()).toBe(EXAMPLES[0].citations[1]);
  });

  it('moves on when a step ends, then to the next question', () => {
    component.goToStep(2);
    component.nextStep();
    expect(component.step()).toBe(3);
    component.nextStep();
    expect(component.step()).toBe(0);
    expect(component.active()).toBe(1);
  });

  it('scores the guesses', () => {
    component.guess(0, true);
    component.guess(1, true);
    component.guess(2, true);
    expect(component.finished()).toBe(true);
    expect(component.score()).toBe(2);
  });

  it('keeps every character when it colours code', () => {
    for (const example of EXAMPLES) {
      const text = toLines(example).map((l) => l.tokens.map((t) => t.text).join(''));
      expect(text.join('\n')).toBe(example.code);
    }
    expect(highlight("return 'a';")[0]).toEqual({ text: 'return', kind: 'keyword' });
  });

  it('cites lines that exist in the example code', () => {
    for (const example of EXAMPLES) {
      const last = example.firstLine + example.code.split('\n').length - 1;
      for (const c of example.citations) {
        expect(c.from).toBeGreaterThanOrEqual(example.firstLine);
        expect(c.to).toBeLessThanOrEqual(last);
      }
    }
  });
});