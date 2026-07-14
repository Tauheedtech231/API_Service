/* eslint-disable @typescript-eslint/no-explicit-any */
// app/api/public/college/form/route.ts
import { NextRequest, NextResponse } from 'next/server';
import mysql from 'mysql2/promise';

const pool = mysql.createPool({
  host: process.env.DB_HOST,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  waitForConnections: true,
  connectionLimit: 10,
  connectTimeout: 60000,
});

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

// ✅ GET: Fetch form fields
export async function GET(request: NextRequest) {
  let connection;
  
  try {
    const searchParams = request.nextUrl.searchParams;
    const college_id = searchParams.get('college_id');
    
    console.log('📥 [Form API GET] Request for college:', college_id);
    
    if (!college_id) {
      return NextResponse.json({ 
        success: false, 
        message: 'college_id required' 
      }, { status: 400, headers: corsHeaders });
    }
    
    connection = await pool.getConnection();
    
    // ✅ STEP 1: Get college template from database
    const [colleges] = await connection.execute(
      `SELECT id, name, template_id FROM colleges WHERE id = ?`,
      [college_id]
    );
    
    const college = (colleges as any[])[0];
    if (!college) {
      return NextResponse.json({ 
        success: false, 
        message: 'College not found' 
      }, { status: 404, headers: corsHeaders });
    }
    
    const templateId = college.template_id || 1;
    console.log(`📌 College ${college_id} uses template: ${templateId}`);
    
    // ✅ STEP 2: Fetch form fields from database
    const [fields] = await connection.execute(
      `SELECT id, field_key, field_label, field_type, field_placeholder, 
              field_options, is_required, is_active, sort_order, section
       FROM form_fields 
       WHERE college_id = ? AND template_id = ? AND is_active = 1
       ORDER BY sort_order ASC`,
      [college_id, templateId]
    );
    
    console.log(`✅ [Form API GET] Found ${(fields as any[]).length} fields`);
    
    return NextResponse.json({
      success: true,
      data: {
        college: {
          id: college.id,
          name: college.name,
          template_id: college.template_id
        },
        fields: fields,
        total_fields: (fields as any[]).length
      }
    }, { headers: corsHeaders });
    
  } catch (error) {
    console.error('❌ [Form API GET] Error:', error);
    return NextResponse.json({ 
      success: false, 
      message: error instanceof Error ? error.message : 'Unknown error' 
    }, { status: 500, headers: corsHeaders });
  } finally {
    if (connection) {
      connection.release();
    }
  }
}

// ✅ POST: Submit application
export async function POST(request: NextRequest) {
  let connection;
  
  try {
    const body = await request.json();
    const { college_id, form_data, student_name, student_email, student_phone } = body;
    
    console.log('📥 [Form API POST] Submitting application for college:', college_id);
    
    if (!college_id || !form_data) {
      return NextResponse.json({ 
        success: false, 
        message: 'college_id and form_data required' 
      }, { status: 400, headers: corsHeaders });
    }
    
    connection = await pool.getConnection();
    
    // ✅ STEP 1: Get college template from database
    const [colleges] = await connection.execute(
      `SELECT id, template_id FROM colleges WHERE id = ?`,
      [college_id]
    );
    
    const college = (colleges as any[])[0];
    if (!college) {
      return NextResponse.json({ 
        success: false, 
        message: 'College not found' 
      }, { status: 404, headers: corsHeaders });
    }
    
    const templateId = college.template_id || 1;
    const applicationId = `APP-${Date.now().toString().slice(-6)}-${Math.random().toString(36).substring(2, 5).toUpperCase()}`;
    
    // ✅ STEP 2: Insert application
    await connection.execute(
      `INSERT INTO applications 
       (college_id, template_id, application_id, student_name, student_email, student_phone, form_data, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')`,
      [college_id, templateId, applicationId, student_name || '', student_email || '', student_phone || '', JSON.stringify(form_data)]
    );
    
    console.log('✅ [Form API POST] Application submitted:', applicationId);
    
    return NextResponse.json({
      success: true,
      message: 'Application submitted successfully',
      data: {
        application_id: applicationId,
        status: 'pending'
      }
    }, { headers: corsHeaders });
    
  } catch (error) {
    console.error('❌ [Form API POST] Error:', error);
    return NextResponse.json({ 
      success: false, 
      message: error instanceof Error ? error.message : 'Unknown error' 
    }, { status: 500, headers: corsHeaders });
  } finally {
    if (connection) {
      connection.release();
    }
  }
}

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders });
}