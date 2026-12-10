# Weather Life AI — Bảo vệ bài tập lớn

## Bài toán và cách trình bày

Bản cũ dùng CART để trả lời có mưa trong 24 giờ hay không. Bản mới dự báo theo giờ và giúp người dùng chọn giờ chạy bộ, phơi đồ, đi chơi hoặc chuẩn bị cho giờ đi và giờ về. Có thể giữ nguyên dự báo Hà Nội, đổi hồ sơ và quan sát lịch đề xuất thay đổi.

## Dữ liệu và mô hình

Kho hiện có dữ liệu khí tượng 2016–2025 tại 8 điểm. Phần bổ sung lấy chuỗi ERA5 từ Open-Meteo tại Hà Nội. Mô hình gió, gió giật và bức xạ dùng 43.824 dòng theo giờ từ 2021–2025. Đây là dữ liệu tái phân tích. Ba LightGBM Regression dùng chung cách tạo đặc trưng, mỗi mô hình học một biến cho các hạn từ 1 đến 24 giờ.

Đầu vào gồm giá trị khí tượng tại 1, 3 và 24 giờ trước thời điểm phát hành cùng giờ địa phương, chu kỳ năm và hạn của thời điểm dự kiến. Huấn luyện trên 2021–2023, validation 2024, đánh giá hồi cứu 2025 và kiểm tra ngoài giai đoạn huấn luyện trên 01–11/2026. Mỗi cửa sổ nằm trọn trong phần đánh giá tương ứng. Dự báo đã có của mưa, lượng mưa, nhiệt độ và độ ẩm được sử dụng cùng ba biến mới.

### Kết quả trên 191.808 lượt dự báo theo hạn, 01–11/2026

| Biến | MAE LightGBM | RMSE | MAE giữ giá trị gần nhất | MAE cùng giờ hôm trước | MAE trung bình tháng và giờ | MAE +1h / +24h |
|---|---:|---:|---:|---:|---:|---:|
| Gió, m/s | 0,683 | 0,887 | 0,890 | 0,837 | 0,790 | 0,486 / 0,720 |
| Gió giật, m/s | 1,242 | 1,598 | 1,919 | 1,536 | 1,456 | 0,913 / 1,318 |
| Bức xạ sóng ngắn, W/m² | 46,76 | 89,82 | 232,00 | 54,76 | 61,60 | 37,48 / 52,85 |

Các con số đo trên dữ liệu hồi cứu ERA5. Gió giật là biến theo định nghĩa của nguồn dữ liệu, còn bức xạ dùng trung bình giờ. Chất lượng vận hành với đầu vào Open-Meteo Forecast cần đánh giá riêng bằng quan trắc và thời điểm dữ liệu được cung cấp. [Open-Meteo Archive](https://open-meteo.com/en/docs/historical-weather-api) · [Open-Meteo Forecast](https://open-meteo.com/en/docs)

## Trả lời góp ý về đặc trưng mưa

Huấn luyện lại ba biến thể LightGBM RainNext24h trên cùng 186.752 cửa sổ train, chọn ngưỡng trên 70.080 cửa sổ validation và chấm trên 69.888 cửa sổ test hồi cứu 2025. Nhóm sau 24 giờ khô có 19.755 cửa sổ, gồm 3.459 ca có mưa. Bộ đầy đủ và bộ bỏ mưa có cùng đặc trưng lịch và địa điểm. Bộ chỉ mưa chỉ giữ các đặc trưng tính từ mưa.

| Bộ đặc trưng | PR-AUC | F1 | Recall sau 24h khô | Precision sau 24h khô |
|---|---:|---:|---:|---:|
| Chỉ lịch sử mưa | 0,8534 | 0,7725 | 14,9% | 54,5% |
| Bỏ toàn bộ đặc trưng mưa | 0,8726 | 0,7987 | 42,9% | 57,6% |
| Đầy đủ | 0,8894 | 0,8051 | 34,0% | 66,6% |

Bộ đầy đủ có F1 và PR-AUC cao nhất toàn tập. Nhóm bỏ mưa phát hiện 1.483 ca trong nhóm sau ngày khô, nhiều hơn 1.177 ca của bộ đầy đủ, với 1.092 cảnh báo nhầm so với 590. Các ngưỡng được chọn theo F1 trên validation, nên đây là kết quả tại điểm vận hành của từng mô hình. Trong mỗi mô hình, lượng mưa 12 giờ trước đứng đầu gain của bộ đầy đủ và độ ẩm trung bình 24 giờ đứng đầu gain của bộ bỏ mưa. Điểm sương dùng trong lần chạy này được ước tính từ nhiệt độ và độ ẩm cùng giờ.

## Các bước demo

1. Mở [Expo Web](http://localhost:8082), chọn Hà Nội rồi vào **Kế hoạch**. Mở **Xem dự báo 24 giờ** để thấy bảy biến và phiên bản mô hình.
2. Chọn hồ sơ đi học bằng xe máy, giờ đi và về, thời lượng chạy và phơi đồ. Chọn giờ yêu thích và mức nhiệt thích hợp. Lưu hồ sơ rồi xem các khung giờ và lý do.
3. Đổi giờ về hoặc sở thích nhiệt độ. So sánh đề xuất mới với đề xuất cũ. Nếu đang dùng bản dự báo trực tiếp, có thể lưu phản hồi trên thiết bị.

Mỗi hoạt động được chấm trên toàn bộ khoảng thời gian. Điểm 0–100 dùng để xếp hạng theo tiêu chí, sau bộ lọc về lịch, thời lượng và điều kiện thời tiết. Chạy bộ và đi chơi giành một khung thời gian có người tham gia. Phơi đồ có thể diễn ra song song nếu người dùng rảnh lúc treo và thu. Một kiểm tra giả lập trên bốn hồ sơ cho thấy cách chỉ xét thời tiết đưa ra 12 khung, 8 khung trùng lịch. Bộ xếp lịch cá nhân hóa đưa ra 8 khung phù hợp và để trống 4 yêu cầu khi chưa thể xếp chung. Đây là kiểm tra ràng buộc phần mềm trên dữ liệu giả lập.

Cảm nhận trong bóng râm được tính từ nhiệt độ, độ ẩm và gió. Heat Index dùng công thức NWS trong phạm vi hiển thị của app. Điểm phù hợp là điểm xếp hạng hoạt động. [Công thức nhiệt độ cảm nhận](https://esd.copernicus.org/articles/14/989/2023/) · [Công thức Heat Index của NWS](https://www.wpc.ncep.noaa.gov/heat_index/details_hi.html)

## Phản biện nhanh

- **Điểm mới là gì?** Người dùng có thể chọn một khung cho cả hoạt động dựa trên thời lượng và lịch, xem yếu tố bất lợi và các phương án khác. Dự báo theo giờ cung cấp dữ liệu cho bước ra quyết định.
- **Tại sao tự train khi đã có Open-Meteo?** Open-Meteo cung cấp dữ liệu huấn luyện và lịch sử cho suy luận. Nhóm có ba mô hình riêng và đã so với ba mốc thống kê. So sánh với dự báo vận hành của Open-Meteo cần thu thập các bản dự báo phát hành cùng thời điểm để chấm công bằng.
- **Các biến ngoài mưa có giá trị gì?** Thí nghiệm bỏ toàn bộ đặc trưng mưa vẫn đạt PR-AUC 0,8726. Trong nhóm sau 24 giờ khô, nó phát hiện nhiều ca hơn bộ đầy đủ, với chi phí báo nhầm cao hơn.
- **Phần nào tự học?** LightGBM học dự báo. Bộ xếp lịch dùng hồ sơ, quy tắc và tìm kiếm các khung giờ. Phản hồi hiện lưu cục bộ để phục vụ nghiên cứu sau này.
- **Giới hạn kiến trúc hiện tại?** Ba biến mới chỉ huấn luyện riêng cho Hà Nội. Bản demo đọc từ artifact và kho dữ liệu hiện có. Hồ sơ và đề xuất nằm trên thiết bị. Khi dùng dữ liệu lịch sử, app hiển thị thời điểm lịch sử tương ứng.

Các bước chạy lại có trong [README](../README.md#kế-hoạch-cá-nhân-theo-thời-tiết). File số liệu máy đọc được nằm trong `outputs/activity_weather/report.json` và `outputs/rain_feature_ablation/report.json`.

### Khởi động lại trên máy demo

Từ thư mục gốc của nhánh, chạy PowerShell để dùng kho dữ liệu và hai mô hình dự báo cũ đã có trên máy. FastAPI giữ cửa sổ này mở.

```powershell
$runtime = (Resolve-Path '../web-demo/outputs/native-demo-20261028T213721').Path
$pg = 'C:/Program Files/PostgreSQL/17/bin/pg_ctl.exe'
& $pg -D "$runtime/postgres" status
if ($LASTEXITCODE -ne 0) {
    & $pg -D "$runtime/postgres" -l "$runtime/postgres.log" -o '-h 127.0.0.1 -p 55435 -c shared_buffers=64MB -c max_connections=20' -w start
}
$connection = Get-Content "$runtime/connection.json" -Raw | ConvertFrom-Json
$env:POSTGRES_HOST = $connection.postgres_host
$env:POSTGRES_PORT = [string]$connection.postgres_port
$env:DWH_DB = $connection.database
$env:POSTGRES_USER = $connection.reader_user
$env:POSTGRES_PASSWORD = $connection.reader_password
$env:OMP_NUM_THREADS = '4'
..\web-demo\.venv-web\Scripts\python.exe -m uvicorn serve_demo:app --app-dir outputs/demo_rebuild --host 127.0.0.1 --port 8001
```

Trong cửa sổ thứ hai, cũng bắt đầu từ gốc nhánh:

```powershell
Set-Location mobile
$env:EXPO_PUBLIC_API_URL = 'http://localhost:8001'
npm run web -- --port 8082
```
