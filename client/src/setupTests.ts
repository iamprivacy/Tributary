// jest-dom adds custom jest matchers for asserting on DOM nodes.
// allows you to do things like:
// expect(element).toHaveTextContent(/react/i)
// learn more: https://github.com/testing-library/jest-dom
import '@testing-library/jest-dom';
// Session state (searches, unsaved changes) must not carry from one test into the next
afterEach(() => window.sessionStorage.clear());
// Card swaps happen at once in tests instead of after their fade.
import { config as transitionConfig } from 'react-transition-group';
transitionConfig.disabled = true;
