'use strict';

/**
 * auth.js — Xử lý giao diện trang Đăng ký, Đăng nhập & Đặt lại mật khẩu (C sở hữu, F12, F13)
 */

document.addEventListener('DOMContentLoaded', () => {
  const PASSWORD_REGEX = /^(?=.*[A-Za-z])(?=.*\d)/;
  const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  // 1. Quản lý Chip thể loại yêu thích trong form Đăng ký
  const genreChips = document.querySelectorAll('.genre-chip');
  const preferredGenresInput = document.getElementById('preferredGenresInput');
  const genreCount = document.getElementById('genreCount');
  const selectedGenres = new Set();
  const MAX_GENRES = 5;

  if (genreChips.length > 0 && preferredGenresInput) {
    genreChips.forEach((chip) => {
      chip.addEventListener('click', () => {
        const genre = chip.getAttribute('data-genre');
        if (selectedGenres.has(genre)) {
          selectedGenres.delete(genre);
          chip.classList.remove('btn-primary', 'text-white');
          chip.classList.add('btn-outline-secondary');
          chip.textContent = `+ ${genre}`;
        } else {
          if (selectedGenres.size >= MAX_GENRES) {
            if (typeof window.showToast === 'function') {
              window.showToast('warning', `Bạn chỉ được chọn tối đa ${MAX_GENRES} thể loại.`);
            } else {
              alert(`Bạn chỉ được chọn tối đa ${MAX_GENRES} thể loại.`);
            }
            return;
          }
          selectedGenres.add(genre);
          chip.classList.remove('btn-outline-secondary');
          chip.classList.add('btn-primary', 'text-white');
          chip.textContent = `✓ ${genre}`;
        }

        const genresArray = Array.from(selectedGenres);
        preferredGenresInput.value = JSON.stringify(genresArray);
        if (genreCount) {
          genreCount.textContent = `Đã chọn: ${selectedGenres.size}/${MAX_GENRES}`;
        }
      });
    });
  }

  // 2. Validate form Đăng nhập ở client
  const loginForm = document.getElementById('loginForm');
  if (loginForm) {
    const emailInput = document.getElementById('email');
    const passwordInput = document.getElementById('password');

    loginForm.addEventListener('submit', (e) => {
      let isValid = true;
      const emailVal = emailInput ? emailInput.value.trim() : '';
      const passVal = passwordInput ? passwordInput.value : '';

      if (!emailVal || !EMAIL_REGEX.test(emailVal)) {
        emailInput?.classList.add('is-invalid');
        isValid = false;
      } else {
        emailInput?.classList.remove('is-invalid');
      }

      if (!passVal) {
        passwordInput?.classList.add('is-invalid');
        isValid = false;
      } else {
        passwordInput?.classList.remove('is-invalid');
      }

      if (!isValid) {
        e.preventDefault();
        e.stopPropagation();
      }
    });

    [emailInput, passwordInput].forEach((inp) => {
      inp?.addEventListener('input', () => inp.classList.remove('is-invalid'));
    });
  }

  // 3. Validate form Đăng ký ở client (kể cả mật khẩu phải có cả chữ cái và chữ số)
  const registerForm = document.getElementById('registerForm');
  if (registerForm) {
    const fullNameInput = document.getElementById('fullName');
    const emailInput = document.getElementById('email');
    const passwordInput = document.getElementById('password');
    const confirmPasswordInput = document.getElementById('confirmPassword');

    registerForm.addEventListener('submit', (e) => {
      let isValid = true;

      const fullNameVal = fullNameInput ? fullNameInput.value.trim() : '';
      if (fullNameVal.length < 2 || fullNameVal.length > 100) {
        fullNameInput?.classList.add('is-invalid');
        isValid = false;
      } else {
        fullNameInput?.classList.remove('is-invalid');
      }

      const emailVal = emailInput ? emailInput.value.trim() : '';
      if (!emailVal || !EMAIL_REGEX.test(emailVal)) {
        emailInput?.classList.add('is-invalid');
        isValid = false;
      } else {
        emailInput?.classList.remove('is-invalid');
      }

      const passVal = passwordInput ? passwordInput.value : '';
      if (passVal.length < 8 || !PASSWORD_REGEX.test(passVal)) {
        passwordInput?.classList.add('is-invalid');
        isValid = false;
      } else {
        passwordInput?.classList.remove('is-invalid');
      }

      if (confirmPasswordInput) {
        if (!confirmPasswordInput.value || passVal !== confirmPasswordInput.value) {
          confirmPasswordInput.classList.add('is-invalid');
          isValid = false;
        } else {
          confirmPasswordInput.classList.remove('is-invalid');
        }
      }

      if (!isValid) {
        e.preventDefault();
        e.stopPropagation();
      }
    });

    fullNameInput?.addEventListener('input', () => {
      if (fullNameInput.value.trim().length >= 2) fullNameInput.classList.remove('is-invalid');
    });
    emailInput?.addEventListener('input', () => {
      if (EMAIL_REGEX.test(emailInput.value.trim())) emailInput.classList.remove('is-invalid');
    });
    passwordInput?.addEventListener('input', () => {
      const val = passwordInput.value;
      if (val.length >= 8 && PASSWORD_REGEX.test(val)) {
        passwordInput.classList.remove('is-invalid');
      }
    });
    confirmPasswordInput?.addEventListener('input', () => {
      if (passwordInput && confirmPasswordInput.value === passwordInput.value) {
        confirmPasswordInput.classList.remove('is-invalid');
      }
    });
  }

  // 4. Validate form Đặt lại mật khẩu ở client
  const resetPasswordForm = document.getElementById('resetPasswordForm');
  if (resetPasswordForm) {
    const newPasswordInput = document.getElementById('newPassword');
    const confirmNewPasswordInput = document.getElementById('confirmNewPassword');

    resetPasswordForm.addEventListener('submit', (e) => {
      let isValid = true;
      const newVal = newPasswordInput ? newPasswordInput.value : '';
      const confirmVal = confirmNewPasswordInput ? confirmNewPasswordInput.value : '';

      if (newVal.length < 8 || !PASSWORD_REGEX.test(newVal)) {
        newPasswordInput?.classList.add('is-invalid');
        isValid = false;
      } else {
        newPasswordInput?.classList.remove('is-invalid');
      }

      if (!confirmVal || newVal !== confirmVal) {
        confirmNewPasswordInput?.classList.add('is-invalid');
        isValid = false;
      } else {
        confirmNewPasswordInput?.classList.remove('is-invalid');
      }

      if (!isValid) {
        e.preventDefault();
        e.stopPropagation();
      }
    });

    newPasswordInput?.addEventListener('input', () => {
      const val = newPasswordInput.value;
      if (val.length >= 8 && PASSWORD_REGEX.test(val)) newPasswordInput.classList.remove('is-invalid');
    });
    confirmNewPasswordInput?.addEventListener('input', () => {
      if (newPasswordInput && confirmNewPasswordInput.value === newPasswordInput.value) {
        confirmNewPasswordInput.classList.remove('is-invalid');
      }
    });
  }
});
