const { KnowledgeEntry, Specialty, syncSequenceFloor } = require('../models');

/**
 * Demo Knowledge Base FAQs (~26 entries) covering clinic policies, parking, VNPay,
 * general logistics, and the clinic's core specialties (Nội tổng quát, Cơ Xương Khớp,
 * Răng Hàm Mặt, Mắt, Tim mạch). Uses {{VAR}} templates for dynamic facts.
 */
const DEMO_KNOWLEDGE_ENTRIES = [
  {
    id: 1,
    title: 'Giờ làm việc và khung giờ tiếp nhận khám',
    answer:
      '{{CLINIC_NAME}} mở cửa phục vụ vào: {{OPEN_HOURS}}. Bệnh nhân có đặt hẹn trước vui lòng có mặt trước giờ khám {{CHECKIN_EARLY_MINUTES}} phút để làm thủ tục check-in tại quầy lễ tân hoặc tự check-in bằng mã QR.',
    tags: ['gio lam viec', 'mo cua', 'dong cua', 'chu nhat', 'checkin'],
    specialtyId: null,
  },
  {
    id: 2,
    title: 'Địa chỉ phòng khám và hotline hỗ trợ',
    answer:
      'Phòng khám tọa lạc tại địa chỉ: {{ADDRESS}}. Tổng đài hỗ trợ hành chính & đặt hẹn: {{HOTLINE}}.',
    tags: ['dia chi', 'vi tri', 'duong di', 'hotline', 'so dien thoai'],
    specialtyId: null,
  },
  {
    id: 3,
    title: 'Chỗ đậu xe máy và ô tô cho người bệnh',
    answer:
      'Phòng khám có bãi giữ xe máy miễn phí ngay tầng trệt và khu vực đỗ ô tô có bảo vệ hướng dẫn phía trước sảnh tại {{ADDRESS}}. Quý khách đi xe ô tô đông người có thể ghé sảnh trả khách trước khi vào bãi.',
    tags: ['dau xe', 'do xe', 'gui xe', 'bai xe', 'xe may', 'o to', 'parking'],
    specialtyId: null,
  },
  {
    id: 4,
    title: 'Giấy tờ cần mang theo khi đi khám',
    answer:
      'Khi đến khám tại {{CLINIC_NAME}}, quý khách vui lòng mang theo Căn cước công dân (CCCD) gắn chip hoặc giấy tờ tùy thân có ảnh, cùng kết quả xét nghiệm/đơn thuốc cũ (nếu có). Phòng khám hiện sử dụng bảng giá dịch vụ công khai theo bác sĩ, không áp dụng thanh toán BHYT nhà nước.',
    tags: ['giay to', 'cccd', 'cmnd', 'bhyt', 'bao hiem', 'mang theo gi'],
    specialtyId: null,
  },
  {
    id: 5,
    title: 'Phương thức thanh toán & cổng VNPay',
    answer:
      'Phòng khám hỗ trợ thanh toán trực tuyến qua cổng VNPay (QR Pay, thẻ ATM nội địa, thẻ quốc tế) đối với lịch khám Online hoặc thanh toán tiền mặt/QR tại quầy lễ tân khi khám Offline. Với lịch thanh toán VNPay, giao dịch giữ chỗ có hiệu lực trong {{PAYMENT_PENDING_TTL_MINUTES}} phút.',
    tags: ['thanh toan', 'vnpay', 'chuyen khoan', 'tien mat', 'qr', 'online'],
    specialtyId: null,
  },
  {
    id: 6,
    title: 'Chính sách đổi lịch khám bệnh nhân',
    answer:
      'Quý khách có thể chủ động đổi lịch khám trước giờ hẹn tối thiểu {{CANCEL_MIN_HOURS}} giờ (tối đa {{MAX_PATIENT_RESCHEDULES}} lần cho mỗi chuỗi lịch hẹn) ngay trên trợ lý chat hoặc trang lịch hẹn nếu cùng chuyên khoa và không phát sinh chênh lệch phí khám. Trường hợp cận giờ dưới {{CANCEL_MIN_HOURS}} giờ hoặc đổi sang bác sĩ khác phí, lễ tân sẽ hỗ trợ trực tiếp.',
    tags: ['doi lich', 'thay doi lich', 'doi gio', 'chinh sach doi lich'],
    specialtyId: null,
  },
  {
    id: 7,
    title: 'Chính sách hủy lịch khám và giới hạn hủy',
    answer:
      'Quý khách được hủy lịch miễn phí trước giờ khám tối thiểu {{CANCEL_MIN_HOURS}} giờ. Lưu ý: hệ thống áp dụng chính sách bảo vệ khung giờ, nếu tài khoản tích lũy đủ {{CANCEL_LOCK_THRESHOLD}} lần tự hủy lịch, quyền đặt lịch online sẽ tạm khóa trong {{BOOKING_LOCK_DURATION_HOURS}} giờ. Các ca hủy cận giờ dưới {{CANCEL_MIN_HOURS}} giờ cần liên hệ lễ tân qua hotline {{HOTLINE}}.',
    tags: ['huy lich', 'chinh sach huy', 'khoa tai khoan', 'hoan tien'],
    specialtyId: null,
  },
  {
    id: 8,
    title: 'Thời gian chờ khám và thời lượng một lượt khám',
    answer:
      'Thời gian chờ cho khách đã đặt hẹn trước thường từ 5 đến 15 phút tính từ lúc check-in đúng khung giờ. Mỗi slot khám tiêu chuẩn kéo dài 20 phút; nếu đặt cho nhiều người cùng lúc (tối đa {{MAX_PATIENTS_PER_APPOINTMENT}} người/lượt), hệ thống tự động xếp các slot liên tiếp nhau.',
    tags: ['thoi gian cho', 'cho lau khong', 'mot luot kham bao lau', 'nhieu nguoi'],
    specialtyId: null,
  },
  {
    id: 9,
    title: 'Đặt lịch khám cho người thân hoặc nhóm nhiều người',
    answer:
      'Một tài khoản có thể đặt lịch khám tối đa {{MAX_PATIENTS_PER_APPOINTMENT}} người trong cùng một lượt hẹn và điền thông tin tiền khám (dị ứng, bệnh nền) riêng cho từng người trong mục Hồ sơ bệnh nhân.',
    tags: ['nguoi than', 'gia dinh', 'nhieu nguoi', 'ho so benh nhan'],
    specialtyId: null,
  },
  {
    id: 10,
    title: 'Hình thức khám trực tuyến (Video Call) hoạt động thế nào?',
    answer:
      'Với lịch khám Online đã được xác nhận và hoàn tất thanh toán (nếu có phí), nút tham gia phòng khám trực tuyến sẽ mở trước giờ hẹn 15 phút tại trang Lịch hẹn của tôi. Quý khách cần chuẩn bị camera, micro và kết nối mạng ổn định.',
    tags: ['kham online', 'video call', 'tu van tu xa', 'truc tuyen'],
    specialtyId: null,
  },
  {
    id: 11,
    title: 'Danh sách chờ (Waitlist) khi hết slot trống',
    answer:
      'Nếu bác sĩ hoặc ngày bạn mong muốn đã kín lịch, bạn có thể đăng ký vào Danh sách chờ. Khi có người bệnh hủy hoặc đổi lịch nhả slot trống, hệ thống tự động giữ chỗ trong 10 phút và gửi thông báo kèm email cho người đăng ký sớm nhất.',
    tags: ['waitlist', 'danh sach cho', 'het slot', 'kin lich'],
    specialtyId: null,
  },
  {
    id: 12,
    title: 'Nội tổng quát & Tiêu hóa: Có cần nhịn ăn trước khi khám không?',
    answer:
      'Theo quy trình chuẩn bị của phòng khám cho chuyên khoa Nội tổng quát / Tiêu hóa: nếu bạn có dự kiến làm xét nghiệm máu (đường huyết, mỡ máu, men gan) hoặc siêu âm ổ bụng/nội soi tiêu hóa buổi sáng, bạn nên nhịn ăn ít nhất 6–8 tiếng trước giờ khám (vẫn có thể uống ít nước lọc, tránh cà phê, sữa, nước ngọt).',
    tags: ['nhin an', 'tieu hoa', 'noi tong quat', 'xet nghiem mau', 'sieu am bung', 'da day'],
    specialtyId: 1,
  },
  {
    id: 13,
    title: 'Khám Nội tổng quát bao gồm những nội dung gì?',
    answer:
      'Bác sĩ Nội tổng quát thăm khám sức khỏe toàn diện, đánh giá các triệu chứng hô hấp, tiêu hóa nhẹ, mệt mỏi, sốt, đau đầu và tầm soát chỉ số cơ bản (huyết áp, mạch, BMI) trước khi chỉ định cận lâm sàng nếu cần.',
    tags: ['noi tong quat', 'kham tong quat', 'dich vu noi khoa'],
    specialtyId: 1,
  },
  {
    id: 14,
    title: 'Chuẩn bị trước khi khám Nội tổng quát định kỳ',
    answer:
      'Bạn nên mặc trang phục thoải mái rộng rãi để thuận tiện đo huyết áp/siêu âm, mang theo đơn thuốc hoặc hồ sơ bệnh án 6 tháng gần nhất và danh sách thuốc/thực phẩm chức năng đang dùng.',
    tags: ['chuan bi kham noi', 'kham dinh ky', 'noi tong quat'],
    specialtyId: 1,
  },
  {
    id: 15,
    title: 'Khám Cơ Xương Khớp cần chuẩn bị gì?',
    answer:
      'Khi đến khám Cơ Xương Khớp, quý khách nên mặc quần áo co giãn, dễ vén tay/chân hoặc lộ vùng khớp đau để bác sĩ kiểm tra biên độ vận động. Hãy mang theo phim X-quang, MRI hoặc kết quả siêu âm khớp cũ (nếu từng chụp trong vòng 1 năm) để tránh phải chụp lại không cần thiết.',
    tags: ['co xuong khop', 'chuan bi', 'x quang', 'mri', 'dau lung', 'khop goi'],
    specialtyId: 2,
  },
  {
    id: 16,
    title: 'Khoa Cơ Xương Khớp tiếp nhận những vấn đề nào?',
    answer:
      'Chuyên khoa Cơ Xương Khớp tiếp nhận thăm khám và phục hồi chức năng cho các vấn đề đau mỏi vai gáy, đau thắt lưng, thoái hóa khớp gối, thoát vị đĩa đệm, viêm gân và chấn thương phần mềm vận động.',
    tags: ['co xuong khop', 'vat ly tri lieu', 'thoat vi dia dem', 'thoai hoa khop'],
    specialtyId: 2,
  },
  {
    id: 17,
    title: 'Có được chụp X-quang ngay trong ngày khi khám Cơ Xương Khớp không?',
    answer:
      'Trong trường hợp bác sĩ Cơ Xương Khớp chỉ định chụp X-quang hoặc siêu âm mô mềm đánh giá khớp, phòng khám sắp xếp thực hiện trong ngày làm việc theo giờ mở cửa ({{OPEN_HOURS}}). Với phụ nữ nghi ngờ mang thai, vui lòng báo trước cho bác sĩ và kỹ thuật viên.',
    tags: ['chup x quang', 'co xuong khop', 'trong ngay'],
    specialtyId: 2,
  },
  {
    id: 18,
    title: 'Chuẩn bị trước khi khám Răng Hàm Mặt',
    answer:
      'Trước khi khám Răng Hàm Mặt, quý khách nên ăn nhẹ và đánh răng sạch sẽ trước giờ hẹn để bác sĩ dễ quan sát tình trạng răng miệng. Nếu đang điều trị bệnh tim mạch, tiểu đường hoặc uống thuốc chống đông máu, hãy khai rõ trong phần tiền khám hoặc báo trực tiếp với nha sĩ trước khi nhổ răng/làm thủ thuật.',
    tags: ['rang ham mat', 'nha khoa', 'chuan bi', 'nho rang', 'cao voi'],
    specialtyId: 3,
  },
  {
    id: 19,
    title: 'Các dịch vụ phổ biến tại chuyên khoa Răng Hàm Mặt',
    answer:
      'Chuyên khoa Răng Hàm Mặt thực hiện khám tổng quát răng miệng, lấy vôi răng, trám răng thẩm mỹ, điều trị tủy, nhổ răng khôn, chỉnh nha và tư vấn phục hình sứ/Implant.',
    tags: ['rang ham mat', 'dich vu nha khoa', 'rang khon', 'implant'],
    specialtyId: 3,
  },
  {
    id: 20,
    title: 'Nhổ răng khôn có cần nhịn ăn không?',
    answer:
      'Với nhổ răng khôn dưới gây tê tại chỗ thông thường, phòng khám khuyến nghị bạn nên ăn nhẹ đầy đủ trước khi đến khoảng 1–2 giờ để tránh tụt đường huyết khi làm thủ thuật (không nhịn đói). Bác sĩ sẽ thăm khám và đánh giá phim trước khi tiến hành.',
    tags: ['nho rang khon', 'nhin an', 'rang ham mat'],
    specialtyId: 3,
  },
  {
    id: 21,
    title: 'Chuẩn bị trước khi khám Mắt và đo thị lực',
    answer:
      'Nếu bạn đang sử dụng kính áp tròng mềm, hãy tháo kính áp tròng và chuyển sang đeo kính gọng ít nhất 24 giờ (hoặc mang hộp đựng kính theo khi khám để tháo) trước khi đo khúc xạ. Vui lòng mang theo cặp kính gọng đang đeo để bác sĩ đối chiếu độ kính cũ. Nếu có nhỏ thuốc giãn đồng tử theo chỉ định, thị lực nhìn gần có thể mờ tạm thời 3–4 giờ nên không tự lái xe ngay sau khám.',
    tags: ['kham mat', 'do thi luc', 'kinh ap trong', 'can thi', 'chuan bi'],
    specialtyId: 4,
  },
  {
    id: 22,
    title: 'Chuyên khoa Mắt khám những vấn đề gì?',
    answer:
      'Chuyên khoa Mắt tiếp nhận đo tật khúc xạ (cận, viễn, loạn thị), khám khô mắt, mỏi mắt văn phòng, viêm kết mạc, sàng lọc đục thủy tinh thể và tăng nhãn áp.',
    tags: ['mat', 'khuc xa', 'kho mat', 'viem ket mac'],
    specialtyId: 4,
  },
  {
    id: 23,
    title: 'Chuẩn bị trước khi khám Tim mạch',
    answer:
      'Khi đi khám Tim mạch, quý khách nên nghỉ ngơi tại sảnh ít nhất 10–15 phút trước khi đo huyết áp, tránh uống cà phê, trà đặc, rượu bia hoặc hút thuốc trước giờ khám 2 giờ. Nếu có xét nghiệm mỡ máu/đường huyết lúc đói buổi sáng, vui lòng nhịn ăn 8 tiếng; vẫn uống thuốc huyết áp hàng ngày với ít nước lọc trừ khi bác sĩ dặn khác.',
    tags: ['tim mach', 'huyet ap', 'dien tim', 'chuan bi', 'nhin an'],
    specialtyId: 5,
  },
  {
    id: 24,
    title: 'Quy định mang theo sổ theo dõi khi khám Tim mạch',
    answer:
      'Người bệnh Tim mạch nên mang theo sổ ghi chép chỉ số huyết áp tại nhà (nếu có đo hàng ngày) và toàn bộ toa thuốc đang sử dụng hoặc chụp ảnh vỏ thuốc để bác sĩ đánh giá tương tác và hiệu quả kiểm soát.',
    tags: ['tim mach', 'huyet ap', 'toa thuoc cu'],
    specialtyId: 5,
  },
  {
    id: 25,
    title: 'Phòng khám có nhận cấp cứu tại chỗ không?',
    answer:
      'Phòng khám Đa khoa Quốc tế Nano Clinic phục vụ khám ngoại trú theo lịch hẹn và không có khoa Hồi sức Cấp cứu 24/7 nội trú. Với các tình huống đe dọa tính mạng như đau ngực dữ dội, khó thở cấp, ngất xỉu, đột quỵ hoặc chảy máu không cầm, vui lòng gọi ngay 115 hoặc tới bệnh viện gần nhất.',
    tags: ['cap cuu', '115', 'dau nguc', 'dot quy'],
    specialtyId: null,
  },
  {
    id: 26,
    title: 'Làm sao xem giá khám chi tiết của từng bác sĩ?',
    answer:
      'Mức phí khám phụ thuộc vào từng bác sĩ và chuyên khoa. Bạn có thể hỏi trực tiếp về phí khám theo bác sĩ/chuyên khoa tại khung chat này hoặc xem tại trang Đặt lịch / Danh sách bác sĩ trên website {{CLINIC_NAME}}.',
    tags: ['gia kham bac si', 'bang gia', 'chi phi'],
    specialtyId: null,
  },
  {
    id: 27,
    title: 'Quy trình đặt lịch khám và thanh toán tại phòng khám',
    answer:
      'Quy trình đặt lịch khám tại {{CLINIC_NAME}} gồm các bước sau:\n1. Chọn chuyên khoa hoặc bác sĩ phù hợp với triệu chứng hay nhu cầu khám.\n2. Chọn ngày và khung giờ còn trống phù hợp với thời gian của bạn.\n3. Điền thông tin bệnh nhân, lý do khám và áp dụng mã ưu đãi (nếu có).\n4. Thanh toán qua cổng VNPay (QR Pay, thẻ ATM nội địa, thẻ quốc tế) đối với khám Online (giữ chỗ {{PAYMENT_PENDING_TTL_MINUTES}} phút) hoặc thanh toán tiền mặt/QR tại quầy lễ tân khi khám Offline.',
    tags: ['quy trinh dat lich', 'huong dan dat lich', 'cach dat lich', 'dat lich kham', 'cac buoc dat lich'],
    specialtyId: null,
  },
];

async function seedDemoKnowledge({ onlyIfEmpty = false } = {}) {
  if (onlyIfEmpty) {
    const count = await KnowledgeEntry.countDocuments({});
    if (count > 0) return { skipped: true, count };
  }

  // Verify which specialty IDs exist so we match real DB cleanly
  const specialties = await Specialty.find({}).select('id name').lean();
  const validSpecIds = new Set(specialties.map((s) => Number(s.id)));

  let upserted = 0;
  for (const item of DEMO_KNOWLEDGE_ENTRIES) {
    const specId = item.specialtyId && validSpecIds.has(item.specialtyId) ? item.specialtyId : item.specialtyId;
    const searchText = KnowledgeEntry.buildKnowledgeSearchText({
      title: item.title,
      answer: item.answer,
      tags: item.tags,
    });

    await KnowledgeEntry.findOneAndUpdate(
      { id: item.id },
      {
        $setOnInsert: {
          id: item.id,
          title: item.title,
          answer: item.answer,
          tags: item.tags,
          specialtyId: specId,
          isActive: true,
          requiresApproval: false,
          searchText,
          version: 1,
        },
      },
      { upsert: true, returnDocument: 'after' },
    );
    upserted += 1;
  }

  const maxEntry = await KnowledgeEntry.findOne().sort({ id: -1 }).lean();
  await syncSequenceFloor('knowledge_entries', maxEntry ? maxEntry.id : 30);
  return { seeded: upserted };
}

module.exports = {
  DEMO_KNOWLEDGE_ENTRIES,
  seedDemoKnowledge,
};
