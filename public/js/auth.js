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

  // 3. Form Đăng ký 2 bước: Bước 1 điền thông tin -> gửi OTP -> Bước 2 nhập mã xác thực 6 số
  const registerForm = document.getElementById('registerForm');
  if (registerForm) {
    const step1El = document.getElementById('registerStep1');
    const step2El = document.getElementById('registerStep2');
    const clientErrorEl = document.getElementById('registerClientError');
    const fullNameInput = document.getElementById('fullName');
    const emailInput = document.getElementById('email');
    const otpInput = document.getElementById('registerOtp');
    const otpTargetEmail = document.getElementById('otpTargetEmail');
    const btnProceedOtp = document.getElementById('btnProceedRegisterOtp');
    const btnSendOtp = document.getElementById('btnSendRegisterOtp');
    const btnBackToStep1 = document.getElementById('btnBackToStep1');
    const otpStatusEl = document.getElementById('registerOtpStatus');
    const passwordInput = document.getElementById('password');
    const confirmPasswordInput = document.getElementById('confirmPassword');

    let cooldownTimer = null;

    const showClientError = (msg) => {
      if (!clientErrorEl) return;
      if (msg) {
        clientErrorEl.textContent = msg;
        clientErrorEl.classList.remove('d-none');
      } else {
        clientErrorEl.textContent = '';
        clientErrorEl.classList.add('d-none');
      }
    };

    const validateStep1 = () => {
      let isValid = true;
      showClientError('');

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

      return isValid;
    };

    const startResendCooldown = () => {
      if (!btnSendOtp) return;
      let left = 30;
      btnSendOtp.disabled = true;
      btnSendOtp.textContent = `Gửi lại mã (${left}s)`;
      clearInterval(cooldownTimer);
      cooldownTimer = setInterval(() => {
        left -= 1;
        if (left <= 0) {
          clearInterval(cooldownTimer);
          btnSendOtp.disabled = false;
          btnSendOtp.textContent = 'Gửi lại mã';
        } else {
          btnSendOtp.textContent = `Gửi lại mã (${left}s)`;
        }
      }, 1000);
    };

    const requestRegisterOtp = async (triggerBtn, moveToStep2 = false) => {
      const emailVal = emailInput ? emailInput.value.trim() : '';
      if (triggerBtn) triggerBtn.disabled = true;
      const prevLabel = triggerBtn ? triggerBtn.innerHTML : '';
      if (triggerBtn) triggerBtn.textContent = 'Đang gửi mã...';

      try {
        const csrfMeta = document.querySelector('meta[name="csrf-token"]');
        const csrfToken = csrfMeta ? csrfMeta.getAttribute('content') : '';
        const res = await fetch('/api/auth/send-register-otp', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
          },
          body: JSON.stringify({ email: emailVal }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.error?.message || data.message || 'Không thể gửi mã xác thực');
        }

        showClientError('');
        if (otpTargetEmail) otpTargetEmail.textContent = emailVal;
        if (otpStatusEl) {
          otpStatusEl.className = 'alert alert-success py-2 px-3 small mb-3';
          otpStatusEl.textContent = data.message || `Mã xác thực 6 chữ số đã được gửi tới ${emailVal}.`;
        }

        if (moveToStep2 && step1El && step2El) {
          step1El.classList.add('d-none');
          step2El.classList.remove('d-none');
        }
        if (triggerBtn) {
          triggerBtn.disabled = false;
          triggerBtn.innerHTML = prevLabel;
        }
        startResendCooldown();
        otpInput?.focus();
      } catch (err) {
        if (triggerBtn) {
          triggerBtn.disabled = false;
          triggerBtn.innerHTML = prevLabel;
        }
        if (moveToStep2) {
          showClientError(err.message || 'Không thể gửi mã xác thực.');
        } else if (otpStatusEl) {
          otpStatusEl.className = 'alert alert-danger py-2 px-3 small mb-3';
          otpStatusEl.textContent = err.message || 'Không thể gửi lại mã xác thực.';
        }
      }
    };

    if (btnProceedOtp) {
      btnProceedOtp.addEventListener('click', () => {
        if (!validateStep1()) return;
        requestRegisterOtp(btnProceedOtp, true);
      });
    }

    if (btnSendOtp) {
      btnSendOtp.addEventListener('click', () => {
        requestRegisterOtp(btnSendOtp, false);
      });
    }

    if (btnBackToStep1 && step1El && step2El) {
      btnBackToStep1.addEventListener('click', () => {
        showClientError('');
        step2El.classList.add('d-none');
        step1El.classList.remove('d-none');
      });
    }

    registerForm.addEventListener('submit', (e) => {
      // Nếu đang ở Bước 1 (vd nhấn Enter) -> validate & gửi mã chuyển sang Bước 2 thay vì submit sớm
      if (step1El && !step1El.classList.contains('d-none')) {
        e.preventDefault();
        if (validateStep1()) {
          requestRegisterOtp(btnProceedOtp, true);
        }
        return;
      }

      if (!validateStep1()) {
        e.preventDefault();
        if (step1El && step2El) {
          step2El.classList.add('d-none');
          step1El.classList.remove('d-none');
        }
        return;
      }

      if (otpInput) {
        const otpVal = otpInput.value.trim();
        if (!/^\d{6}$/.test(otpVal)) {
          otpInput.classList.add('is-invalid');
          e.preventDefault();
          e.stopPropagation();
        } else {
          otpInput.classList.remove('is-invalid');
        }
      }
    });

    fullNameInput?.addEventListener('input', () => {
      if (fullNameInput.value.trim().length >= 2) fullNameInput.classList.remove('is-invalid');
    });
    emailInput?.addEventListener('input', () => {
      if (EMAIL_REGEX.test(emailInput.value.trim())) emailInput.classList.remove('is-invalid');
    });
    otpInput?.addEventListener('input', () => {
      if (/^\d{6}$/.test(otpInput.value.trim())) otpInput.classList.remove('is-invalid');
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
    const resetEmailInput = document.getElementById('resetEmail');
    const resetOtpInput = document.getElementById('resetOtp');
    const newPasswordInput = document.getElementById('newPassword');
    const confirmNewPasswordInput = document.getElementById('confirmNewPassword');

    resetPasswordForm.addEventListener('submit', (e) => {
      let isValid = true;
      if (resetEmailInput) {
        const em = resetEmailInput.value.trim();
        if (!em || !EMAIL_REGEX.test(em)) {
          resetEmailInput.classList.add('is-invalid');
          isValid = false;
        } else {
          resetEmailInput.classList.remove('is-invalid');
        }
      }
      if (resetOtpInput) {
        if (!/^\d{6}$/.test(resetOtpInput.value.trim())) {
          resetOtpInput.classList.add('is-invalid');
          isValid = false;
        } else {
          resetOtpInput.classList.remove('is-invalid');
        }
      }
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
