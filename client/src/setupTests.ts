// jest-dom adds custom jest matchers for asserting on DOM nodes.
// allows you to do things like:
// expect(element).toHaveTextContent(/react/i)
// learn more: https://github.com/testing-library/jest-dom
import '@testing-library/jest-dom';
import { configure } from '@testing-library/react';
// A cold CI worker renders its first dialog slower than the default 1 second
configure({ asyncUtilTimeout: 5000 });
// Session state (searches, unsaved changes) must not carry from one test into the next
afterEach(() => window.sessionStorage.clear());
// Card swaps happen at once in tests instead of after their fade.
import { config as transitionConfig } from 'react-transition-group';
transitionConfig.disabled = true;
