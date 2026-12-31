import { useEffect, useState, type FormEvent } from 'react';
import { Alert, Button, Card, Col, Container, Form, Row, Spinner } from 'react-bootstrap';
import { Link } from 'react-router-dom';
import { Lock, Settings, Sparkles } from 'lucide-react';
import { fetchMyProfile, updateMyProfile, type UserProfile } from '../../api/user';
import { changePasswordApi } from '../../api/auth';
import { useAuth } from '../../hooks/useAuth';
import { useToast } from '../../components/common/ToastProvider';

const VN_PHONE_REGEX = /^(?:\+84|0)[1-9]\d{8}$/;

function normalizeGender(value?: string | null): string {
  const upper = String(value || '').toUpperCase();
  if (upper === 'MALE') return 'Male';
  if (upper === 'FEMALE') return 'Female';
  if (upper === 'OTHER') return 'Other';
  return 'Other';
}

export default function AccountSettingsPage() {
  const { user, updateUser, logout } = useAuth();
  const { showSuccess, showError } = useToast();

  const [loading, setLoading] = useState(true);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [fullName, setFullName] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [gender, setGender] = useState('Other');
  const [savingProfile, setSavingProfile] = useState(false);

  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    fetchMyProfile()
      .then((data) => {
        if (!alive) return;
        setProfile(data);
        setFullName(data.fullName || '');
        setPhoneNumber(data.phoneNumber || '');
        setGender(normalizeGender(data.gender));
        setErrorMsg(null);
      })
      .catch((err) => {
        if (!alive) return;
        setErrorMsg(err instanceof Error ? err.message : 'Không thể tải thông tin tài khoản.');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const handleSaveAccount = async (e: FormEvent) => {
    e.preventDefault();
    if (!fullName.trim()) {
      showError('Họ và tên không được để trống.');
      return;
    }
    const trimmedPhone = phoneNumber.trim();
    if (trimmedPhone && !VN_PHONE_REGEX.test(trimmedPhone)) {
      const msg =
        'Số điện thoại không hợp lệ. Vui lòng nhập 10 chữ số (VD: 0901234567 hoặc +84901234567).';
      setPhoneError(msg);
      showError(msg);
      return;
    }
    setPhoneError(null);
    setSavingProfile(true);
    try {
      const updated = await updateMyProfile({
        fullName: fullName.trim(),
        phoneNumber: trimmedPhone || undefined,
        gender,
      });
      setProfile(updated);
      updateUser({
        fullName: updated.fullName || fullName.trim(),
        phoneNumber: updated.phoneNumber ?? (trimmedPhone || undefined),
        gender: updated.gender || gender,
      });
      showSuccess('Đã cập nhật thông tin tài khoản.');
    } catch (err) {
      showError(err instanceof Error ? err.message : 'Cập nhật thất bại.');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleChangePassword = async (e: FormEvent) => {
    e.preventDefault();
    if (!oldPassword || !newPassword || !confirmPassword) {
      showError('Vui lòng nhập đầy đủ mật khẩu hiện tại và mật khẩu mới.');
      return;
    }
    if (newPassword.length < 6) {
      showError('Mật khẩu mới cần ít nhất 6 ký tự.');
      return;
    }
    if (newPassword !== confirmPassword) {
      showError('Mật khẩu xác nhận không khớp.');
      return;
    }

    const email = profile?.email || user?.email || '';
    setSavingPassword(true);
    try {
      await changePasswordApi({
        email,
        oldPassword,
        newPassword,
        confirmPassword,
      });
      setOldPassword('');
      setNewPassword('');
      setConfirmPassword('');
      showSuccess('Đổi mật khẩu thành công! Vui lòng đăng nhập lại bằng mật khẩu mới.');
      await logout('/login');
    } catch (err) {
      showError(err instanceof Error ? err.message : 'Đổi mật khẩu thất bại.');
    } finally {
      setSavingPassword(false);
    }
  };

  return (
    <Container className="py-4" style={{ maxWidth: 820 }}>
      <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-4">
        <div>
          <h1 className="h4 fw-bold mb-1 d-inline-flex align-items-center gap-2">
            <Settings size={22} className="text-primary" aria-hidden="true" />
            <span>Cài đặt tài khoản &amp; Đổi mật khẩu</span>
          </h1>
          <p className="text-muted small mb-0">
            Quản lý thông tin đăng nhập của bạn. Các hồ sơ khám bệnh (bản thân &amp; người thân) được quản lý trực tiếp trong tab Trợ lý AI.
          </p>
        </div>
        <Link to="/ai-assistant" className="btn btn-outline-primary btn-sm fw-semibold">
          <Sparkles size={15} aria-hidden="true" />
          <span>Quay lại Trợ lý AI</span>
        </Link>
      </div>

      {errorMsg && <Alert variant="danger">{errorMsg}</Alert>}

      {loading ? (
        <Card body className="text-center py-4">
          <Spinner animation="border" size="sm" className="me-2" />
          Đang tải thông tin tài khoản...
        </Card>
      ) : (
        <Row className="g-4">
          <Col md={12}>
            <Card className="shadow-sm border-0">
              <Card.Body className="p-4">
                <h2 className="h6 fw-bold mb-3">Thông tin tài khoản chính</h2>
                <Form onSubmit={handleSaveAccount}>
                  <Row className="g-3">
                    <Col sm={6}>
                      <Form.Group>
                        <Form.Label className="small fw-semibold">Họ và tên</Form.Label>
                        <Form.Control
                          value={fullName}
                          onChange={(e) => setFullName(e.target.value)}
                          required
                        />
                      </Form.Group>
                    </Col>
                    <Col sm={6}>
                      <Form.Group>
                        <Form.Label className="small fw-semibold">Email đăng nhập</Form.Label>
                        <Form.Control value={profile?.email || user?.email || ''} disabled />
                      </Form.Group>
                    </Col>
                    <Col sm={6}>
                      <Form.Group>
                        <Form.Label className="small fw-semibold">Số điện thoại</Form.Label>
                        <Form.Control
                          type="tel"
                          inputMode="tel"
                          maxLength={15}
                          value={phoneNumber}
                          placeholder="0901234567"
                          isInvalid={Boolean(phoneError)}
                          onChange={(e) => {
                            setPhoneNumber(e.target.value);
                            if (phoneError) setPhoneError(null);
                          }}
                        />
                        {phoneError ? (
                          <Form.Control.Feedback type="invalid">{phoneError}</Form.Control.Feedback>
                        ) : (
                          <Form.Text className="text-muted">
                            Định dạng số Việt Nam 10 chữ số (VD: 0901234567 hoặc +84901234567).
                          </Form.Text>
                        )}
                      </Form.Group>
                    </Col>
                    <Col sm={6}>
                      <Form.Group>
                        <Form.Label className="small fw-semibold">Giới tính</Form.Label>
                        <Form.Select value={gender} onChange={(e) => setGender(e.target.value)}>
                          <option value="Male">Nam</option>
                          <option value="Female">Nữ</option>
                          <option value="Other">Khác</option>
                        </Form.Select>
                      </Form.Group>
                    </Col>
                  </Row>
                  <div className="mt-3">
                    <Button type="submit" variant="primary" size="sm" className="fw-semibold px-3" disabled={savingProfile}>
                      {savingProfile ? 'Đang lưu...' : 'Lưu thông tin'}
                    </Button>
                  </div>
                </Form>
              </Card.Body>
            </Card>
          </Col>

          <Col md={12}>
            <Card className="shadow-sm border-0">
              <Card.Body className="p-4">
                <h2 className="h6 fw-bold mb-2 d-inline-flex align-items-center gap-2">
                  <Lock size={16} className="text-primary" aria-hidden="true" />
                  <span>Đổi mật khẩu</span>
                </h2>
                <p className="text-muted small mb-3">
                  Lưu ý: Tài khoản đăng nhập bằng <strong>Google</strong> hoặc <strong>Facebook</strong> quản lý mật khẩu trực tiếp qua nhà cung cấp (không hỗ trợ đổi mật khẩu tại đây). Sau khi đổi mật khẩu thành công, bạn sẽ cần đăng nhập lại.
                </p>
                <Form onSubmit={handleChangePassword}>
                  <Row className="g-3">
                    <Col sm={4}>
                      <Form.Group>
                        <Form.Label className="small fw-semibold">Mật khẩu hiện tại</Form.Label>
                        <Form.Control
                          type="password"
                          value={oldPassword}
                          onChange={(e) => setOldPassword(e.target.value)}
                          required
                        />
                      </Form.Group>
                    </Col>
                    <Col sm={4}>
                      <Form.Group>
                        <Form.Label className="small fw-semibold">Mật khẩu mới</Form.Label>
                        <Form.Control
                          type="password"
                          value={newPassword}
                          onChange={(e) => setNewPassword(e.target.value)}
                          required
                        />
                      </Form.Group>
                    </Col>
                    <Col sm={4}>
                      <Form.Group>
                        <Form.Label className="small fw-semibold">Nhập lại mật khẩu mới</Form.Label>
                        <Form.Control
                          type="password"
                          value={confirmPassword}
                          onChange={(e) => setConfirmPassword(e.target.value)}
                          required
                        />
                      </Form.Group>
                    </Col>
                  </Row>
                  <div className="mt-3">
                    <Button type="submit" variant="outline-primary" size="sm" className="fw-semibold px-3" disabled={savingPassword}>
                      {savingPassword ? 'Đang đổi...' : 'Cập nhật mật khẩu'}
                    </Button>
                  </div>
                </Form>
              </Card.Body>
            </Card>
          </Col>
        </Row>
      )}
    </Container>
  );
}
